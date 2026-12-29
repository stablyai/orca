import { once } from 'node:events'
import type * as http from 'node:http'
import { createServer, type RequestListener, type Server } from 'node:http'
import type { Socket } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  setDefaultProxySessionResolver,
  type ProxySession
} from '../../network/electron-default-proxy-session'
import { setMainHttpClient } from '../../network/http-client'
import { applyProxySettingsToSession } from '../../network/proxy-settings'
import { fetchRelayUpstream } from './bot-tool-relay-upstream'

vi.mock('node:http', async (importOriginal) => {
  const actual = await importOriginal<typeof http>()
  return { ...actual, request: vi.fn(actual.request) }
})

const servers: Server[] = []
const sentToMainClient: string[] = []
// What Chromium's proxy policy answers for a loopback URL.
let loopbackRoute = 'DIRECT'
let proxySession: ProxySession
let proxyAnswer: () => Promise<string>

beforeEach(() => {
  sentToMainClient.length = 0
  loopbackRoute = 'DIRECT'
  proxyAnswer = async () => loopbackRoute
  proxySession = {
    resolveProxy: () => proxyAnswer(),
    setProxy: async () => {}
  }
  setMainHttpClient({
    fetch: async (url) => {
      sentToMainClient.push(url)
      return new Response(null, { status: 204 })
    },
    proxySession: () => null
  })
  setDefaultProxySessionResolver(() => proxySession)
})

afterEach(() => {
  setMainHttpClient(null)
  setDefaultProxySessionResolver(null)
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    server.close()
  }
})

async function listen(handler: RequestListener): Promise<number> {
  const server = createServer(handler)
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  return typeof address === 'object' && address ? address.port : 0
}

describe('fetchRelayUpstream', () => {
  it('does not route on a DIRECT answer from a policy that changed while it was resolving', async () => {
    const port = await listen((_req, res) => res.writeHead(204).end())
    const url = `http://127.0.0.1:${port}/mcp`
    await applyProxySettingsToSession(proxySession, {}, { env: {} })
    let settleRoute: (route: string) => void = () => {}
    let asked = (): void => {}
    const asking = new Promise<void>((resolve) => (asked = resolve))
    proxyAnswer = () =>
      new Promise<string>((resolve) => {
        settleRoute = resolve
        asked()
      })
    const call = fetchRelayUpstream(url, { method: 'POST' })
    await asking
    // The new policy applies while the old rules' DIRECT answer is still in hand.
    await applyProxySettingsToSession(
      proxySession,
      { httpProxyUrl: 'http://proxy.example:3128' },
      { env: {} }
    )
    settleRoute('DIRECT')
    expect((await call).status).toBe(204)
    expect(sentToMainClient).toEqual([url])
  })

  it('sends a call once more when its reused keep-alive socket was already closed', async () => {
    const served: string[] = []
    const used = new WeakSet<Socket>()
    const port = await listen((req, res) => {
      if (used.has(req.socket)) {
        // The server's idle timeout won the race: the reused socket closes before any answer.
        req.socket.destroy()
        return
      }
      used.add(req.socket)
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        served.push(Buffer.concat(chunks).toString())
        res.end('ok')
      })
    })
    const url = `http://127.0.0.1:${port}/mcp`
    const call = (body: string): Promise<Response> =>
      fetchRelayUpstream(url, { method: 'POST', body: new TextEncoder().encode(body) })
    expect(await (await call('first')).text()).toBe('ok')
    expect(await (await call('second')).text()).toBe('ok')
    expect(served).toEqual(['first', 'second'])
  })

  it('does not send a call again once the server has answered with 103', async () => {
    const served: string[] = []
    const used = new WeakSet<Socket>()
    const port = await listen((req, res) => {
      if (used.has(req.socket)) {
        // The server has the call; the reset that follows must not replay it.
        res.writeEarlyHints({ link: '</a>; rel=preload' })
        setTimeout(() => req.socket.destroy(), 20)
        return
      }
      used.add(req.socket)
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        served.push(Buffer.concat(chunks).toString())
        res.end('ok')
      })
    })
    const url = `http://127.0.0.1:${port}/mcp`
    const call = (body: string): Promise<Response> =>
      fetchRelayUpstream(url, { method: 'POST', body: new TextEncoder().encode(body) })
    expect(await (await call('first')).text()).toBe('ok')
    await expect(call('second')).rejects.toThrow()
    expect(served).toEqual(['first'])
  })
})
