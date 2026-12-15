import { once } from 'node:events'
import type * as http from 'node:http'
import {
  createServer,
  IncomingMessage,
  request,
  type RequestListener,
  type Server
} from 'node:http'
import { Socket } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  setDefaultProxySessionResolver,
  type ProxySession
} from '../../network/electron-default-proxy-session'
import { setMainHttpClient } from '../../network/http-client'
import { applyProxySettingsToSession } from '../../network/proxy-settings'
import { fetchRelayUpstream, sendUpstream } from './bot-tool-relay-upstream'

vi.mock('node:http', async (importOriginal) => {
  const actual = await importOriginal<typeof http>()
  return { ...actual, request: vi.fn(actual.request) }
})

const servers: Server[] = []
const sentToMainClient: string[] = []
const sentInitsToMainClient: (RequestInit | undefined)[] = []
// What Chromium's proxy policy answers for a loopback URL.
let loopbackRoute = 'DIRECT'
let proxySession: ProxySession
let proxyAnswer: () => Promise<string>

beforeEach(() => {
  sentToMainClient.length = 0
  sentInitsToMainClient.length = 0
  loopbackRoute = 'DIRECT'
  proxyAnswer = async () => loopbackRoute
  proxySession = {
    resolveProxy: () => proxyAnswer(),
    setProxy: async () => {}
  }
  setMainHttpClient({
    fetch: async (url, init) => {
      sentToMainClient.push(url)
      sentInitsToMainClient.push(init)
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
  it("keeps plain-http loopback out of the app client's per-host socket pool", async () => {
    const port = await listen((_req, res) => res.writeHead(204).end())
    const loopback = [
      `http://localhost:${port}/mcp`,
      `http://127.0.0.1:${port}/mcp`,
      `http://127.1:${port}/mcp`,
      `http://[::1]:${port}/mcp`
    ]
    const proxied = [
      'https://127.0.0.1:4000/mcp',
      'https://localhost/mcp',
      'http://tools.localhost:4000/mcp',
      'http://127.0.0.1.example.com/mcp',
      'http://192.168.1.5:4000/mcp',
      'https://mcp.example.com/mcp'
    ]
    for (const url of [...loopback, ...proxied]) {
      // [::1] has no listener (and may have no IPv6); only the route matters here.
      await fetchRelayUpstream(url, { method: 'POST', signal: AbortSignal.timeout(1_000) }).catch(
        () => undefined
      )
    }
    expect(sentToMainClient).toEqual(proxied)
  })

  it('leaves loopback to the app client when a `<-loopback>` rule proxies it, or on a headless host', async () => {
    const port = await listen((_req, res) => res.writeHead(204).end())
    const url = `http://127.0.0.1:${port}/mcp`
    loopbackRoute = 'PROXY 127.0.0.1:8888'
    await fetchRelayUpstream(url, { method: 'POST' })
    setDefaultProxySessionResolver(null)
    await fetchRelayUpstream(url, { method: 'POST' })
    expect(sentToMainClient).toEqual([url, url])
  })

  it('stops waiting on a proxy answer the caller has given up on', async () => {
    proxyAnswer = () => new Promise<string>(() => {})
    const gaveUp = new AbortController()
    const call = fetchRelayUpstream('http://127.0.0.1:4000/mcp', {
      method: 'POST',
      signal: gaveUp.signal
    })
    gaveUp.abort()
    await expect(call).rejects.toThrow()
    expect(sentToMainClient).toEqual([])
  })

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

  it('answers a call while 7 event streams are open, and ending a stream frees its socket', async () => {
    let open = 0
    const port = await listen((req, res) => {
      if (req.method === 'GET') {
        open += 1
        req.socket.on('close', () => (open -= 1))
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(': open\n\n')
        return
      }
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        res.writeHead(200, [
          ['content-type', 'application/json'],
          ['set-cookie', 'a=1'],
          ['set-cookie', 'b=2']
        ])
        res.end(Buffer.concat(chunks))
      })
    })
    const url = `http://127.0.0.1:${port}/mcp`
    const streams = Array.from({ length: 7 }, () => new AbortController())
    const readers: ReadableStreamDefaultReader<Uint8Array>[] = []
    for (const stream of streams) {
      const response = await fetchRelayUpstream(url, { method: 'GET', signal: stream.signal })
      const reader = response.body?.getReader()
      await reader?.read()
      if (reader) {
        readers.push(reader)
      }
    }
    expect(open).toBe(7)
    const answer = await fetchRelayUpstream(url, {
      method: 'POST',
      body: new TextEncoder().encode('{"id":1}'),
      signal: AbortSignal.timeout(1_000)
    })
    expect(answer.headers.getSetCookie()).toEqual(['a=1', 'b=2'])
    expect(await answer.text()).toBe('{"id":1}')
    // The caller's own signal: a Request's signal follows it only while the Request is alive.
    const signals = vi.mocked(request).mock.calls.map((call) => call[1].signal)
    for (const stream of streams) {
      expect(signals.filter((signal) => signal === stream.signal)).toHaveLength(1)
    }
    // The relay aborts when the agent or its sign-in goes, and cancels the body when a write fails.
    for (const stream of streams.slice(1)) {
      stream.abort()
    }
    await expect.poll(() => open).toBe(1)
    await readers[0].cancel()
    await expect.poll(() => open).toBe(0)
  })

  it('rejects on an abort before the headers, as the relay’s 504 deadline needs', async () => {
    const deadline = new AbortController()
    let closed = false
    const port = await listen((req) => {
      req.on('close', () => (closed = true))
      deadline.abort()
    })
    const call = fetchRelayUpstream(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      body: new Uint8Array(),
      signal: deadline.signal
    })
    await expect(call).rejects.toThrow()
    await expect.poll(() => closed).toBe(true)
  })

  it('omits ambient session cookies while preserving explicit Bearer headers on upstream calls', async () => {
    await fetchRelayUpstream('https://mcp.example.com/app/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer tc-token', 'x-custom': '1' }
    })
    await fetchRelayUpstream('https://mcp.example.com/app/mcp', {
      method: 'POST',
      credentials: 'include',
      headers: { authorization: 'Bearer tc-token' }
    })
    expect(sentInitsToMainClient).toHaveLength(2)
    for (const init of sentInitsToMainClient) {
      expect(init?.credentials).toBe('omit')
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer tc-token')
    }
    expect(new Headers(sentInitsToMainClient[0]?.headers).get('x-custom')).toBe('1')

    const seenInits: RequestInit[] = []
    const req = Object.assign(new IncomingMessage(new Socket()), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: 'TCSESSIONID=ambient',
        authorization: 'Bearer relay-token'
      }
    })
    onTestFinished(() => {
      req.socket.destroy()
    })
    await sendUpstream(
      async (_url, init) => {
        seenInits.push(init)
        return new Response('{}', { status: 200 })
      },
      req,
      {
        kind: 'ready',
        url: 'https://mcp.example.com/app/mcp',
        headers: { Authorization: 'Bearer upstream-token' },
        session: 's1'
      },
      Buffer.from('{"jsonrpc":"2.0","id":1,"method":"initialize"}'),
      new AbortController().signal
    )
    expect(seenInits).toHaveLength(1)
    expect(seenInits[0]?.credentials).toBe('omit')
    expect(seenInits[0]?.redirect).toBe('manual')
    const forwardedHeaders = new Headers(seenInits[0]?.headers)
    expect(forwardedHeaders.get('authorization')).toBe('Bearer upstream-token')
    expect(forwardedHeaders.get('cookie')).toBeNull()
  })
})
