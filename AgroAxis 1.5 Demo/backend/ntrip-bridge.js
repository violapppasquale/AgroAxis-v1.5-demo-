const http = require('http');
const net = require('net');
const tls = require('tls');
const WebSocket = require('ws');

const PORT = process.env.PORT || 8081;
const ENV_DEFAULTS = {
  host: process.env.NTRIP_HOST || '',
  port: Number(process.env.NTRIP_PORT) || 2101,
  mountpoint: process.env.NTRIP_MOUNT || '',
  user: process.env.NTRIP_USER || '',
  password: process.env.NTRIP_PASSWORD || '',
  ssl: String(process.env.NTRIP_SSL || 'false').toLowerCase() === 'true',
};

// Server HTTP (serve per health-check e per l'upgrade WS)
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('OK\n');
});

// WebSocket su *quello stesso* server HTTP
const wss = new WebSocket.Server({ server });

wss.on('listening', () => {
  console.log(`HTTP/WS server listening on :${PORT}`);
});

wss.on('connection', (ws) => {
  console.log('WS client connected');

  let casterSocket = null;
  let connected = false;

  const cleanup = () => {
    try { casterSocket?.end(); } catch {}
    casterSocket = null;
    connected = false;
  };

  ws.on('close', cleanup);
  ws.on('error', (e) => { 
    console.error('WS error:', e.message); 
    cleanup(); 
  });

  ws.on('message', (raw) => {
    // FIX: Convertiamo sempre in stringa per vedere cosa è arrivato
    const messageString = raw.toString(); 
    // console.log('📩 Messaggio ricevuto (raw):', messageString.substring(0, 100)); // Decommenta se vuoi log prolisso

    let msg;
    try { 
      msg = JSON.parse(messageString); 
    } catch (e) { 
      // Se non è JSON, potrebbe essere binario, ignoriamo
      return; 
    }

    // --- Logica di connessione ---
    if (msg.type === 'connect' && !connected) {
      const host = (msg.host ?? ENV_DEFAULTS.host ?? '').trim();
      const port = Number(msg.port ?? ENV_DEFAULTS.port ?? (ENV_DEFAULTS.ssl ? 443 : 2101));
      const mountpoint = (msg.mountpoint ?? msg.mount ?? ENV_DEFAULTS.mountpoint ?? '').trim();
      const user = msg.user ?? ENV_DEFAULTS.user ?? '';
      const password = msg.password ?? ENV_DEFAULTS.password ?? '';
      const ssl = (typeof msg.ssl === 'boolean') ? msg.ssl : ENV_DEFAULTS.ssl;
      const useTLS = !!ssl;

      if (!host || !mountpoint) {
        connected = false;
        try { ws.send(JSON.stringify({ type:'error', message:'Host e mountpoint obbligatori' })); } catch {}
        return;
      }

      connected = true;
      console.log(`🔌 Tentativo connessione a: ${host}:${port || (useTLS ? 443 : 2101)} Mount:${mountpoint} (SSL:${useTLS})`);

      const opts = { host, port: port || (useTLS ? 443 : 2101) };
      
      // Timeout di sicurezza
      const sock = useTLS ? tls.connect(opts) : net.connect(opts);
      
      sock.setTimeout(10000); 
      sock.on('timeout', () => {
        console.error('❌ Timeout connessione al Caster');
        try { ws.send(JSON.stringify({ type:'error', message:'Timeout con il Caster NTRIP' })); } catch {}
        sock.destroy();
      });

      sock.on('connect', () => {
        console.log('✅ TCP Connesso al Caster! Invio credenziali...');
        casterSocket = sock;

        const auth = Buffer.from(`${user || ''}:${password || ''}`).toString('base64');
        const req =
          `GET /${mountpoint} HTTP/1.1\r\n` +
          `Host: ${host}\r\n` +
          `User-Agent: NTRIP AgroAxis-Bridge/1.0\r\n` +
          (user ? `Authorization: Basic ${auth}\r\n` : '') +
          `Connection: keep-alive\r\n` +
          `Ntrip-Version: Ntrip/2.0\r\n\r\n`;

        sock.write(req);
        
        // --- Gestione risposta header ---
        let buf = Buffer.alloc(0), headerDone = false;
        
        const onData = (chunk) => {
          if (!headerDone) {
            buf = Buffer.concat([buf, chunk]);
            const s = buf.toString('utf8');
            const i = s.indexOf('\r\n\r\n');
            if (i >= 0) {
              headerDone = true;
              const header = s.slice(0, i);
              const rest = buf.slice(i + 4);
              console.log('📄 Risposta Caster:', header.split('\r\n')[0]); 

              const ok = header.includes('200') || header.includes('ICY 200');
              if (!ok) {
                console.error('❌ Errore Handshake:', header);
                try { ws.send(JSON.stringify({ type:'error', message:'Mountpoint o Password errati' })); } catch {}
                try { ws.close(); } catch {}
                try { sock.end(); } catch {}
                return;
              }
              
              // Se siamo qui, è tutto OK
              try { ws.send(JSON.stringify({ type:'status', message:'STREAMING ATTIVO' })); } catch {}
              
              // Invia eventuali dati binari residui arrivati col chunk dell'header
              if (rest.length && ws.readyState === WebSocket.OPEN) ws.send(rest);
              
              // Rimuovi questo listener e passa alla modalità "pipe" diretta
              sock.off('data', onData);
              sock.on('data', (b) => { 
                if (ws.readyState === WebSocket.OPEN) ws.send(b); 
              });
            }
          }
        };
        sock.on('data', onData);
      });

      sock.on('error', (e) => {
        console.error('❌ Errore Socket Caster:', e.message);
        try { ws.send(JSON.stringify({ type:'error', message:e.message })); } catch {}
        try { ws.close(); } catch {}
      });

      sock.on('close', () => {
        console.log('⚠️ Caster ha chiuso la connessione');
        try { ws.close(); } catch {}
      });
    }

    if (msg.type === 'gga' && casterSocket && msg.sentence) {
      const line = msg.sentence.trim().replace(/\n+$/,'') + '\r\n';
      try { casterSocket.write(line); } catch(e) { console.error('Errore invio GGA', e); }
    }

    if (msg.type === 'disconnect') {
      console.log('Richiesta disconnessione manuale');
      try { ws.close(); } catch {}
    }
  });
});

server.listen(PORT, () => {
  console.log(`Ready on :${PORT}`);
});