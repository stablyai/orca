import { once } from 'node:events'
import { createServer } from 'node:http'
import { json } from 'node:stream/consumers'
import { expect, it } from 'vitest'
import { closeAgentSession, openAgentSession, serveAgentSession } from './shared-mcp-session'

it('answers only unfinished calls when sharing stops after progress', async () => {
  const progress = Promise.withResolvers<void>()
  const protocolVersion = '2025-06-18'
  const session = await openAgentSession(
    { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'test', version: '1' } },
    {
      onInitialized: () => {},
      onSetLevel: async () => {},
      onClose: () => {},
      onRequest: async (_, request, extra) => {
        if (request.method === 'ping') {
          return {}
        }
        await extra.sendNotification({
          method: 'notifications/progress',
          params: { progressToken: 'work', progress: 1 }
        })
        progress.resolve()
        return new Promise(() => {})
      }
    }
  )
  const server = createServer(async (req, res) => {
    await serveAgentSession(session, req, res, await json(req), () => false)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected a TCP address')
    }
    const post = (body: unknown) =>
      fetch(`http://127.0.0.1:${address.port}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...(session.transport.sessionId ? { 'mcp-session-id': session.transport.sessionId } : {})
        },
        body: JSON.stringify(body)
      })
    const init = await post({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion, capabilities: {}, clientInfo: { name: 'agent', version: '1' } }
    })
    await init.text()
    const response = await post([
      { jsonrpc: '2.0', id: 2, method: 'ping' },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'write', _meta: { progressToken: 'work' } }
      }
    ])
    await progress.promise
    closeAgentSession(session)

    const messages = (await response.text())
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => JSON.parse(line.slice(5)))
    expect(messages).toContainEqual(expect.objectContaining({ method: 'notifications/progress' }))
    expect(messages.filter((message) => 'id' in message)).toMatchObject([
      { id: 2, result: {} },
      { id: 3, error: { code: -32000 } }
    ])
  } finally {
    await session.server.close()
    server.closeAllConnections()
    server.close()
  }
})
