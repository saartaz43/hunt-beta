import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';
import { RoomManager } from './server/RoomManager.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface HuntServerHandle {
  server: http.Server;
  roomManager: RoomManager;
  port: number;
  close: () => Promise<void>;
}

export async function startHuntServer(options?: {
  port?: number;
  host?: string;
  enableVite?: boolean;
}): Promise<HuntServerHandle> {
  const port = options?.port ?? Number(process.env.PORT || 3000);
  const host = options?.host ?? '0.0.0.0';
  const isProd = process.env.NODE_ENV === 'production';
  const useVite = options?.enableVite ?? !isProd;

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());

  const roomManager = new RoomManager();

  // REST room preview endpoint for invite links (/?room=CODE) across devices
  app.get('/api/rooms/:roomId', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    const preview = await roomManager.getRoomPreviewAsync(req.params.roomId || '');
    if (!preview.ok) {
      res.status(404).json(preview);
      return;
    }
    res.json(preview);
  });

  if (useVite) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const urlPath = (request.url || '').split('?')[0];
    if (urlPath !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  wss.on('connection', (ws) => {
    ws.on('message', (data) => {
      roomManager.handleMessage(ws, String(data));
    });
    ws.on('close', () => {
      roomManager.handleDisconnect(ws);
    });
    ws.on('error', () => {
      roomManager.handleDisconnect(ws);
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(port, host, () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;

  return {
    server,
    roomManager,
    port: actualPort,
    close: async () => {
      roomManager.dispose();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

// Start directly when invoked as main entrypoint (`tsx server.ts` or `node server.ts`)
const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
  startHuntServer()
    .then(({ port }) => {
      console.log(`THE HUNT server listening on http://0.0.0.0:${port}`);
    })
    .catch((err) => {
      console.error('Failed to start THE HUNT server:', err);
      process.exit(1);
    });
}
