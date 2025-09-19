require('dotenv').config();
const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const OpenAI = require('openai');

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
const SYSTEM_PROMPT =
  process.env.SYSTEM_PROMPT ||
  'You are a concise helpful assistant for WhatsApp. Keep answers short and practical.';
// ==== MEMORY (simple per-user chat history) ====
const fs = require('fs');
const MEMORY_PATH = './memory.json';
const MAX_TURNS = 8;                 // keep last N user+assistant pairs
const MAX_CONTEXT_CHARS = 6000;      // hard cap to keep prompt small

/** In-RAM memory: { [jid]: [{role:'user'|'assistant', content:'...'}] } */
let MEM = {};
try { if (fs.existsSync(MEMORY_PATH)) MEM = JSON.parse(fs.readFileSync(MEMORY_PATH,'utf8')); } catch {}

function saveMem() {
  try { fs.writeFileSync(MEMORY_PATH, JSON.stringify(MEM, null, 2)); } catch {}
}

function resetMem(jid) {
  delete MEM[jid];
  saveMem();
}

function pushMem(jid, role, content) {
  if (!MEM[jid]) MEM[jid] = [];
  MEM[jid].push({ role, content: String(content || '').slice(0, 2000) }); // per-message cap
  // keep at most MAX_TURNS*2 messages (user+assistant pairs)
  const overflow = MEM[jid].length - (MAX_TURNS * 2);
  if (overflow > 0) MEM[jid].splice(0, overflow);
  // trim by total chars
  let total = MEM[jid].reduce((n, m) => n + m.content.length, 0);
  while (total > MAX_CONTEXT_CHARS && MEM[jid].length > 2) {
    const removed = MEM[jid].shift();
    total -= removed.content.length;
  }
  saveMem();
}

function getContextMessages(jid, systemPrompt) {
  const history = MEM[jid] || [];
  // system + rolling history + (latest user appended later in askAI call)
  return [{ role: 'system', content: systemPrompt }, ...history];
}

// --- WhatsApp client ---
const wa = new Client({
  authStrategy: new LocalAuth({ clientId: 'ai-bridge-1' }),
  puppeteer: {
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', // ← use system Chrome
    headless: false,                           // keep false for first run (QR); true later
    args: ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage']
  },
  takeoverOnConflict: true,
  takeoverTimeoutMs: 60000,
  restartOnAuthFail: true,
  qrMaxRetries: 10
});
wa.on('qr', qr => { console.log('Scan this QR:'); qrcode.generate(qr, { small: true }); });
wa.on('ready', () => console.log('✅ WhatsApp ready'));
wa.on('auth_failure', m => console.error('auth_failure:', m));
wa.on('disconnected', r => console.error('disconnected:', r));

// --- Core: route incoming DMs to AI and reply back ---
wa.on('message', async (msg) => {
  try {
    const isGroup = msg.from.endsWith('@g.us');
    if (isGroup) return;
    if (!msg.body || msg.type !== 'chat') {
      await safeReply(msg, "I can only read text for now. Please send your message as text.");
      return;
    }

    const jid = msg.from;
    const userText = msg.body.trim();
    if (!userText) return;

    // --- commands ---
    if (/^\/reset$/i.test(userText)) {
      resetMem(jid);
      await safeReply(msg, "Context cleared. Start fresh 👌");
      return;
    }
    if (/^\/context$/i.test(userText)) {
      const hist = MEM[jid] || [];
      const preview = hist.map(h => `${h.role}: ${h.content}`).join('\n').slice(0, 1200) || '(empty)';
      await safeReply(msg, "Current context (last turns):\n" + preview);
      return;
    }
    if (/^\/help$/i.test(userText)) {
      await safeReply(msg, "Commands:\n/reset – clear memory\n/context – show current context\n(Just chat normally; I remember recent turns.)");
      return;
    }

    // presence + typing indicator
    await wa.sendPresenceAvailable();
    await wa.sendSeen(jid);
    const chat = await msg.getChat();
    await chat.sendStateTyping();

    // --- memory: store the user's message BEFORE calling AI ---
    pushMem(jid, 'user', userText);

    // ask AI with context
    const aiText = await askAIWithMemory(jid, userText);

    // stop typing and reply
    await chat.clearState();
    await safeReply(msg, aiText);

    // memory: store assistant reply
    pushMem(jid, 'assistant', aiText);

  } catch (err) {
    console.error('handler error:', err?.message || err);
    try { await safeReply(msg, "Sorry—couldn’t process that just now. Please try again."); } catch {}
  }
});



// --- Ask the AI (OpenAI Chat) ---
async function askAI(userText, from) {
  // Guard rails: truncate very long messages
  const text = String(userText).slice(0, 4000);

  // You can swap the model to anything you have access to (e.g., "gpt-4o-mini", "gpt-4.1-mini")
  const resp = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    temperature: 0.5,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: text }
    ]
  });

  const out = resp.choices?.[0]?.message?.content?.trim();
  return out || "I couldn't generate a response.";
}

// --- Utility: reply safely (handles very long outputs) ---
async function safeReply(msg, text) {
  const chunks = splitWhatsApp(text, 3800); // WA hard limit ~4k; keep margin
  for (const part of chunks) {
    await msg.reply(part);
  }
}

// Split long text into chunks without breaking words too badly
function splitWhatsApp(str, max) {
  if (!str || str.length <= max) return [str || ''];
  const parts = [];
  let s = str;
  while (s.length > max) {
    let cut = s.lastIndexOf('\n', max);
    if (cut < max * 0.6) cut = s.lastIndexOf(' ', max);
    if (cut < 0) cut = max;
    parts.push(s.slice(0, cut));
    s = s.slice(cut).trim();
  }
  if (s) parts.push(s);
  return parts;
}
// --- Memory-aware AI call ---
async function askAIWithMemory(jid, latestUserText) {
  const messages = getContextMessages(jid, SYSTEM_PROMPT);
  messages.push({ role: 'user', content: String(latestUserText).slice(0, 4000) });

  const resp = await openai.chat.completions.create({
    model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
    temperature: 0.4,
    messages
  });

  const out = resp.choices?.[0]?.message?.content?.trim();
  return out || "I couldn't generate a response.";
}


wa.initialize();
