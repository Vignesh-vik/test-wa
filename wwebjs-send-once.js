const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');

// accept digits or a JID; normalize to digits for getNumberId
const RAW = (process.argv[2] || '').replace(/[^\d]/g, '');
const TEXT = process.argv.slice(3).join(' ') || 'Hello from wwebjs 🚀';

const client = new Client({
  authStrategy: new LocalAuth({ clientId: 'sender-1' }),
  puppeteer: {
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', // <-- your Chrome
    headless: false,
    args: ['--headless=new','--no-sandbox','--disable-dev-shm-usage']
  }
});

client.on('qr', (qr) => { console.log('Scan this QR:'); qrcode.generate(qr, { small: true }); });
client.on('ready', async () => {
  console.log('✅ ready');
  // resolve number → JID, then send
  try {
    const numberId = await client.getNumberId(RAW);
    if (!numberId) { console.error('❌ Not on WhatsApp:', RAW); process.exit(2); }
    const jid = numberId._serialized;
    const m = await client.sendMessage(jid, TEXT);
    console.log('✅ sent id:', m?.id?._serialized || m?.id);
    process.exit(0);
  } catch (e) {
    console.error('❌ send failed:', e?.message || e);
    process.exit(1);
  }
});
client.initialize();
