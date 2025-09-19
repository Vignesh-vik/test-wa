const venom = require('venom-bot');
const log = (...a) => console.log(new Date().toISOString(), ...a);

venom
  .create(
    'session-bot',
    (_b64, asciiQR) => { log('QR READY — scan:'); console.log(asciiQR); },
    (status) => log('Session status:', status),
    {
      multidevice: true,
      headless: false, // keep false while debugging; flip to true later
      browserArgs: ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage'],
      logQR: true,
      autoClose: false,

      // IMPORTANT: avoid system Chrome for now; use Puppeteer Chromium
      useChrome: false
      // (do NOT set browserPathExecutable/executablePath)
    }
  )
  .then(start)
  .catch((err) => log('create() failed:', err));

async function start(client) {
  log('Venom launched. Setting up listeners...');

  client.onStateChange((s) => log('STATE:', s));
  client.onStreamChange((s) => log('STREAM:', s));

  // Log ANY inbound event so we can see if messages are flowing
  client.onAnyMessage((m) => {
    log('ANY msg:', {
      from: m.from,
      isGroup: m.isGroupMsg,
      type: m.type,
      body: (m.body || '').replace(/\s+/g, ' ').slice(0, 120)
    });
  });

  // Main handler
  client.onMessage(async (msg) => {
    log('IN msg:', {
      from: msg.from,
      isGroup: msg.isGroupMsg,
      type: msg.type,
      body: (msg.body || '').replace(/\s+/g, ' ').slice(0, 120)
    });

    if (!msg.isGroupMsg) {
      try {
        await client.sendText(msg.from, `echo: ${msg.body || ''}`);
        log('Replied to', msg.from);
      } catch (e) {
        log('sendText error:', e?.message || e);
      }
    }
  });

  // Instead of getAllChats(), do a very light warm-up (optional)
  try {
    const contacts = await client.getAllContacts();
    log('Contacts loaded =', Array.isArray(contacts) ? contacts.length : 'n/a');
  } catch (e) {
    log('getAllContacts failed (non-fatal):', e?.message || e);
  }

  log('✅ Ready. DM this bot from a DIFFERENT number and watch for ANY/IN logs.');
}
