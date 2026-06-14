const net = require('net');
const express = require('express');
const path = require('path');
const fs = require('fs');

// ========== Tunnel Engine ==========

class TunnelManager {
  constructor() {
    this.tunnels = new Map(); // id -> tunnel info
    this.servers = new Map(); // id -> net.Server
    this.nextId = 1;
    this.configFile = path.join(__dirname, 'tunnels.json');
    this.loadTunnels();
  }

  loadTunnels() {
    try {
      if (fs.existsSync(this.configFile)) {
        const data = JSON.parse(fs.readFileSync(this.configFile, 'utf8'));
        data.forEach(t => {
          this.tunnels.set(t.id, { ...t, status: 'stopped' });
          this.nextId = Math.max(this.nextId, t.id + 1);
        });
      }
    } catch (e) {
      console.error('Failed to load tunnels config:', e.message);
    }
  }

  saveTunnels() {
    const data = Array.from(this.tunnels.values()).map(t => ({
      id: t.id,
      name: t.name,
      bindPort: t.bindPort,
      targetHost: t.targetHost,
      targetPort: t.targetPort,
    }));
    fs.writeFileSync(this.configFile, JSON.stringify(data, null, 2));
  }

  createTunnel(name, targetHost, targetPort, bindPort) {
    // Check port conflict
    for (const [id, t] of this.tunnels) {
      if (t.bindPort === bindPort) {
        return { success: false, error: `Port ${bindPort} is already used by tunnel #${id}` };
      }
    }

    const id = this.nextId++;
    const tunnel = { id, name, targetHost, targetPort, bindPort, status: 'stopped' };
    this.tunnels.set(id, tunnel);
    this.saveTunnels();
    return { success: true, tunnel };
  }

  async startTunnel(id) {
    const tunnel = this.tunnels.get(id);
    if (!tunnel) return { success: false, error: 'Tunnel not found' };
    if (tunnel.status === 'running') return { success: false, error: 'Tunnel already running' };

    return new Promise((resolve) => {
      const server = net.createServer((clientConn) => {
        // Connect to target Minecraft server
        const targetConn = net.createConnection({ host: tunnel.targetHost, port: tunnel.targetPort }, () => {
          // Bidirectional pipe
          clientConn.pipe(targetConn);
          targetConn.pipe(clientConn);
        });

        targetConn.on('error', (err) => {
          console.error(`[Tunnel #${id}] Target connection error: ${err.message}`);
          clientConn.end();
        });

        clientConn.on('error', (err) => {
          console.error(`[Tunnel #${id}] Client connection error: ${err.message}`);
          targetConn.end();
        });

        // Cleanup when one side disconnects
        clientConn.on('close', () => targetConn.end());
        targetConn.on('close', () => clientConn.end());
      });

      server.on('error', (err) => {
        tunnel.status = 'error';
        this.servers.delete(id);
        resolve({ success: false, error: err.message });
      });

      server.listen(tunnel.bindPort, '0.0.0.0', () => {
        tunnel.status = 'running';
        this.servers.set(id, server);
        console.log(`[Tunnel #${id}] ${tunnel.name} — Listening on 0.0.0.0:${tunnel.bindPort} → ${tunnel.targetHost}:${tunnel.targetPort}`);
        resolve({ success: true, tunnel });
      });
    });
  }

  async stopTunnel(id) {
    const tunnel = this.tunnels.get(id);
    if (!tunnel) return { success: false, error: 'Tunnel not found' };
    if (tunnel.status !== 'running') return { success: false, error: 'Tunnel is not running' };

    const server = this.servers.get(id);
    if (server) {
      return new Promise((resolve) => {
        server.close(() => {
          tunnel.status = 'stopped';
          this.servers.delete(id);
          console.log(`[Tunnel #${id}] ${tunnel.name} — Stopped`);
          resolve({ success: true, tunnel });
        });
        // Force close all connections
        server.getConnections((err, count) => {
          if (count > 0) server.unref();
        });
      });
    }
    tunnel.status = 'stopped';
    return { success: true, tunnel };
  }

  async deleteTunnel(id) {
    if (this.tunnels.has(id)) {
      const tunnel = this.tunnels.get(id);
      if (tunnel.status === 'running') {
        await this.stopTunnel(id);
      }
      this.tunnels.delete(id);
      this.saveTunnels();
      return { success: true };
    }
    return { success: false, error: 'Tunnel not found' };
  }

  getTunnels() {
    return Array.from(this.tunnels.values());
  }

  getTunnel(id) {
    return this.tunnels.get(id) || null;
  }

  getPublicIp() {
    // Try to determine the public-facing IP/hostname
    const os = require('os');
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
      for (const iface of interfaces[name]) {
        if (iface.family === 'IPv4' && !iface.internal) {
          return iface.address;
        }
      }
    }
    return 'localhost';
  }
}

// ========== Express App ==========

const app = express();
const PORT = process.env.PORT || 3000;
const tunnelManager = new TunnelManager();

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// --- REST API ---

// List all tunnels
app.get('/api/tunnels', (req, res) => {
  res.json({ tunnels: tunnelManager.getTunnels() });
});

// Get single tunnel
app.get('/api/tunnels/:id', (req, res) => {
  const tunnel = tunnelManager.getTunnel(parseInt(req.params.id));
  if (!tunnel) return res.status(404).json({ error: 'Tunnel not found' });
  res.json({ tunnel });
});

// Create tunnel
app.post('/api/tunnels', async (req, res) => {
  const { name, targetHost, targetPort, bindPort } = req.body;

  if (!name || !targetHost || !targetPort || !bindPort) {
    return res.status(400).json({ error: 'Missing required fields: name, targetHost, targetPort, bindPort' });
  }

  const tPort = parseInt(targetPort);
  const bPort = parseInt(bindPort);

  if (isNaN(tPort) || tPort < 1 || tPort > 65535) {
    return res.status(400).json({ error: 'Invalid targetPort' });
  }
  if (isNaN(bPort) || bPort < 1 || bPort > 65535) {
    return res.status(400).json({ error: 'Invalid bindPort' });
  }
  if (bPort === PORT) {
    return res.status(400).json({ error: `Port ${bPort} is used by the web server` });
  }

  const result = tunnelManager.createTunnel(name, targetHost, tPort, bPort);
  if (!result.success) {
    return res.status(409).json({ error: result.error });
  }

  res.status(201).json({ tunnel: result.tunnel });
});

// Start tunnel
app.post('/api/tunnels/:id/start', async (req, res) => {
  const result = await tunnelManager.startTunnel(parseInt(req.params.id));
  if (!result.success) return res.status(400).json({ error: result.error });
  res.json({ tunnel: result.tunnel });
});

// Stop tunnel
app.post('/api/tunnels/:id/stop', async (req, res) => {
  const result = await tunnelManager.stopTunnel(parseInt(req.params.id));
  if (!result.success) return res.status(400).json({ error: result.error });
  res.json({ tunnel: result.tunnel });
});

// Delete tunnel
app.delete('/api/tunnels/:id', async (req, res) => {
  const result = await tunnelManager.deleteTunnel(parseInt(req.params.id));
  if (!result.success) return res.status(404).json({ error: result.error });
  res.json({ success: true });
});

// Get server info (public IP, etc.)
app.get('/api/server-info', (req, res) => {
  const localIp = tunnelManager.getPublicIp();
  res.json({
    hostname: require('os').hostname(),
    localIp,
    webPort: PORT,
    platform: process.platform,
    nodeVersion: process.version,
  });
});

// Get server port info - help user know which ports are used
app.get('/api/ports/status', (req, res) => {
  const tunnels = tunnelManager.getTunnels();
  const usedPorts = tunnels.map(t => ({ id: t.id, port: t.bindPort, status: t.status }));
  res.json({
    webServerPort: PORT,
    tunnels: usedPorts,
  });
});

// ========== Start Server ==========

const server = app.listen(PORT, () => {
  console.log('==============================================');
  console.log('  Minecraft Tunnel Server');
  console.log('  Cross-region Minecraft TCP Proxy');
  console.log('==============================================');
  console.log(`  Web UI:      http://0.0.0.0:${PORT}`);
  console.log(`  Config file: ${tunnelManager.configFile}`);
  console.log(`  Node:        ${process.version}`);
  console.log('==============================================');
  console.log('  How to use:');
  console.log(`  1. Open http://0.0.0.0:${PORT} in your browser`);
  console.log('  2. Add your Minecraft server (IP:Port)');
  console.log('  3. Set a public bind port for the tunnel');
  console.log('  4. Start the tunnel');
  console.log('  5. Share the server IP:bindPort with friends!');
  console.log('==============================================');
});

module.exports = { app, server, tunnelManager };