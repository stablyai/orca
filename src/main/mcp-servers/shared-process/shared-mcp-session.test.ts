import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import { LATEST_PROTOCOL_VERSION, type InitializeResult } from '@modelcontextprotocol/sdk/types.js'
import {
  closeAgentSession,
  openAgentSession,
  serveAgentSession,
  type AgentSession
} from './shared-mcp-session'

const CHILD_INIT: InitializeResult = {
  protocolVersion: LATEST_PROTOCOL_VERSION,
  capabilities: { tools: {} },
  serverInfo: { name: 'test-mcp', version: '1.0.0' }
}

async function startServer(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>
): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    void handler(req, res).catch(() => {
      if (!res.headersSent) {
        res.writeHead(500)
      }
      res.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return { server, url: `http://127.0.0.1:${port}/mcp` }
}

async function stopServer(server: Server): Promise<void> {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
}

async function makeSession(): Promise<AgentSession> {
  return openAgentSession(CHILD_INIT, {
    onInitialized: () => {},
    onSetLevel: async () => {},
    onRequest: async () => ({}),
    onClose: () => {}
  })
}

describe('serveAgentSession', () => {
  it('resolves promptly when res emits close during handleRequest before writableFinished or destroyed', async () => {
    const session = await makeSession()
    vi.spyOn(session.transport, 'handleRequest').mockImplementation(async (_req, res) => {
      // Simulate close firing while writableFinished and destroyed are still false.
      res.emit('close')
    })

    const { server, url } = await startServer(async (req, res) => {
      await serveAgentSession(session, req, res, undefined, () => false)
      res.end('ok')
    })

    try {
      const response = await fetch(url)
      expect(response.status).toBe(200)
      expect(await response.text()).toBe('ok')
      expect(session.open).toBe(0)
    } finally {
      closeAgentSession(session)
      await stopServer(server)
    }
  })

  it('clears a stale normalizeRequestIds entry when a reused request id arrives without normalization', async () => {
    const session = await makeSession()
    const firstInFlight = Promise.withResolvers<void>()
    const releaseFirst = Promise.withResolvers<void>()
    let observedSecondNormalize: boolean | null = null
    let callCount = 0

    vi.spyOn(session.transport, 'handleRequest').mockImplementation(async (_req, res) => {
      callCount += 1
      if (callCount === 1) {
        expect(session.normalizeRequestIds.has(1)).toBe(true)
        firstInFlight.resolve()
        await releaseFirst.promise
        res.end('first')
        return
      }
      observedSecondNormalize = session.normalizeRequestIds.has(1)
      res.end('second')
    })

    const { server, url } = await startServer(async (req, res) => {
      const normalize = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('norm') === '1'
      const body = { jsonrpc: '2.0', id: 1, method: 'tools/list' }
      await serveAgentSession(session, req, res, body, () => false, normalize)
    })

    try {
      const firstPromise = fetch(`${url}?norm=1`, { method: 'POST' })
      await firstInFlight.promise

      const secondResponse = await fetch(`${url}?norm=0`, { method: 'POST' })
      expect(secondResponse.status).toBe(200)
      expect(observedSecondNormalize).toBe(false)

      releaseFirst.resolve()
      const firstResponse = await firstPromise
      expect(firstResponse.status).toBe(200)
      expect(session.open).toBe(0)
      expect(session.requestAborts.size).toBe(0)
      expect(session.normalizeRequestIds.size).toBe(0)
    } finally {
      releaseFirst.resolve()
      closeAgentSession(session)
      await stopServer(server)
    }
  })
})
