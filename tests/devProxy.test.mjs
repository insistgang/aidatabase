import assert from 'node:assert/strict';
import { createServer as createHttpServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { createServer } from 'vite';

test('development forwards learning events and admin authorization to the local API', async () => {
  const backend = createHttpServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/learning-api/stats' && request.headers['x-admin-token'] !== 'fixture-token') {
      response.writeHead(401).end(JSON.stringify({ detail: 'Unauthorized' }));
      return;
    }
    response.end(JSON.stringify({
      path: request.url,
      body: Buffer.concat(chunks).toString(),
      token: request.headers['x-admin-token'],
    }));
  });
  backend.listen(0, '127.0.0.1');
  await once(backend, 'listening');
  const previousTarget = process.env.LEARNING_API_PROXY_TARGET;
  process.env.LEARNING_API_PROXY_TARGET = `http://127.0.0.1:${backend.address().port}`;
  let vite;
  try {
    vite = await createServer({
      server: { host: '127.0.0.1', port: 0 },
      optimizeDeps: { noDiscovery: true, include: [] },
    });
    await vite.listen();
    const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
    const body = JSON.stringify({ event_type: 'visit', session_id: 'fixture-session' });
    const event = await fetch(`${base}/learning-api/events`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
    });
    assert.equal(event.status, 200);
    assert.deepEqual(await event.json(), { path: '/learning-api/events', body });
    assert.equal((await fetch(`${base}/learning-api/stats`)).status, 401);
    const stats = await fetch(`${base}/learning-api/stats`, {
      headers: { 'X-Admin-Token': 'fixture-token' },
    });
    assert.equal((await stats.json()).token, 'fixture-token');
  } finally {
    await vite?.close();
    await new Promise((resolve) => backend.close(resolve));
    if (previousTarget === undefined) delete process.env.LEARNING_API_PROXY_TARGET;
    else process.env.LEARNING_API_PROXY_TARGET = previousTarget;
  }
});
