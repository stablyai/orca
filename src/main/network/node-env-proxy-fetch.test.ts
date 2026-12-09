import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse
} from 'node:http'
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https'
import { connect as netConnect, type Socket } from 'node:net'
import * as tls from 'node:tls'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSelfSignedCertForHost } from '../../shared/network/websocket/test-self-signed-cert'
import { fetchGoogleIdentity } from '../antigravity/google-userinfo-identity'
import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { setMainHttpClient } from './http-client'
import { fetchWithNodeEnvProxy } from './node-env-proxy-fetch'

function listen(
  server: Server | HttpsServer
): Promise<{ port: number; close: () => Promise<void> }> {
  const sockets = new Set<Socket>()
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        reject(new Error('Expected TCP address'))
        return
      }
      resolve({
        port: address.port,
        close: () => {
          sockets.forEach((s) => s.destroy())
          return new Promise<void>((done) => server.close(() => done()))
        }
      })
    })
  })
}

async function startProxy(options: {
  connectForwardPort?: number
  hangConnect?: boolean
  onHttp?: (req: IncomingMessage, res: ServerResponse, body: string) => void
}) {
  const connects: { url: string; proxyAuthorization: string | undefined }[] = []
  const httpRequests: (string | undefined)[][] = []
  const server = createHttpServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      httpRequests.push([
        req.method,
        req.url,
        req.headers.authorization,
        req.headers.cookie,
        req.headers['content-type'],
        body
      ])
      if (options.onHttp) {
        options.onHttp(req, res, body)
      } else {
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.end('ok')
      }
    })
  })
  server.on('connect', (req, clientSocket: Socket, head) => {
    connects.push({ url: req.url ?? '', proxyAuthorization: req.headers['proxy-authorization'] })
    if (options.hangConnect || !options.connectForwardPort) {
      return
    }
    const upstream = netConnect(options.connectForwardPort, '127.0.0.1', () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length > 0) {
        upstream.write(head)
      }
      upstream.pipe(clientSocket)
      clientSocket.pipe(upstream)
    })
    upstream.on('error', () => clientSocket.destroy())
    clientSocket.on('error', () => upstream.destroy())
  })
  return { ...(await listen(server)), connects, httpRequests }
}

describe('fetchWithNodeEnvProxy', () => {
  const cleanups: (() => Promise<void> | void)[] = []

  afterEach(async () => {
    vi.unstubAllEnvs()
    setMainHttpClient(null)
    while (cleanups.length > 0) {
      await cleanups.pop()!()
    }
  })

  it('tunnels HTTPS Google userinfo via HTTPS_PROXY with Basic auth, User-Agent, and redirect: error', async () => {
    let originHeaders: IncomingMessage['headers'] = {}
    let mode: 'ok' | 'redirect' = 'ok'
    const { key, cert } = createSelfSignedCertForHost('openidconnect.googleapis.com')
    const origin = await listen(
      createHttpsServer({ key, cert }, (req, res) => {
        originHeaders = req.headers
        if (mode === 'redirect') {
          res.writeHead(302, { location: 'https://other.example.invalid/steal' })
          res.end()
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            sub: 'google-sub-1',
            email: 'headless@example.invalid',
            email_verified: true
          })
        )
      })
    )
    cleanups.push(origin.close)

    const defaultCas = tls.getCACertificates('default')
    tls.setDefaultCACertificates([...defaultCas, cert])
    cleanups.push(() => tls.setDefaultCACertificates(defaultCas))

    const proxy = await startProxy({ connectForwardPort: origin.port })
    cleanups.push(proxy.close)

    for (const envKey of [
      'https_proxy',
      'HTTP_PROXY',
      'http_proxy',
      'ALL_PROXY',
      'all_proxy',
      'NO_PROXY',
      'no_proxy'
    ]) {
      vi.stubEnv(envKey, '')
    }
    vi.stubEnv('HTTPS_PROXY', `http://alice%40corp:s3cr%3At@127.0.0.1:${proxy.port}`)

    expect(await fetchGoogleIdentity('tok-123')).toEqual({
      issuer: 'https://accounts.google.com',
      subject: 'google-sub-1',
      email: 'headless@example.invalid'
    })
    expect(proxy.connects).toEqual([
      {
        url: 'openidconnect.googleapis.com:443',
        proxyAuthorization: `Basic ${Buffer.from('alice@corp:s3cr:t').toString('base64')}`
      }
    ])
    // Proxy credentials must never leak inside the TLS tunnel to the target origin.
    expect(originHeaders['proxy-authorization']).toBeUndefined()
    expect(originHeaders.authorization).toBe('Bearer tok-123')
    expect(originHeaders['user-agent']).toBeTruthy()

    mode = 'redirect'
    await expect(fetchGoogleIdentity('tok-123')).rejects.toThrow('Could not reach Google')
    expect(proxy.connects).toHaveLength(2)
  })

  it('strips auth headers on cross-origin redirects, preserves HEAD on 303, and proxies redirects from NO_PROXY origins', async () => {
    const proxy = await startProxy({
      onHttp: (req, res) => {
        if (req.url === 'http://origin-a.example.invalid/start') {
          res.writeHead(303, { location: 'http://origin-b.example.invalid/target' })
          res.end()
          return
        }
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.end(req.method === 'HEAD' ? '' : 'proxied-ok')
      }
    })
    cleanups.push(proxy.close)

    const direct = await listen(
      createHttpServer((req, res) => {
        res.writeHead(req.method === 'POST' ? 307 : 302, {
          location: 'http://external.example.invalid/file'
        })
        res.end()
      })
    )
    cleanups.push(direct.close)

    const env = { HTTP_PROXY: `http://user:pass@127.0.0.1:${proxy.port}`, NO_PROXY: '127.0.0.1' }

    const headRes = await fetchWithNodeEnvProxy(
      'http://origin-a.example.invalid/start',
      { method: 'HEAD', headers: { Authorization: 'Bearer secret', Cookie: 'sid=1' } },
      env
    )
    expect(headRes.status).toBe(200)
    await cancelUnreadResponseBody(headRes)

    const postRes = await fetchWithNodeEnvProxy(
      'http://origin-a.example.invalid/start',
      { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'payload' },
      env
    )
    expect(await postRes.text()).toBe('proxied-ok')

    const directPostToProxy = await fetchWithNodeEnvProxy(
      `http://127.0.0.1:${direct.port}/redirect`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer local-secret' },
        body: new URLSearchParams({ k: 'replay-me' })
      },
      env
    )
    expect(await directPostToProxy.text()).toBe('proxied-ok')

    expect(proxy.httpRequests).toEqual([
      ['HEAD', 'http://origin-a.example.invalid/start', 'Bearer secret', 'sid=1', undefined, ''],
      ['HEAD', 'http://origin-b.example.invalid/target', undefined, undefined, undefined, ''],
      [
        'POST',
        'http://origin-a.example.invalid/start',
        undefined,
        undefined,
        'text/plain',
        'payload'
      ],
      ['GET', 'http://origin-b.example.invalid/target', undefined, undefined, undefined, ''],
      [
        'POST',
        'http://external.example.invalid/file',
        undefined,
        undefined,
        'application/x-www-form-urlencoded;charset=UTF-8',
        'k=replay-me'
      ]
    ])
  })

  it('settles on non-standard upstream status codes and aborts hanging CONNECT handshakes cleanly', async () => {
    const badStatusProxy = await startProxy({
      onHttp: (_req, res) => {
        res.socket?.end('HTTP/1.1 600 Bad Status\r\nContent-Length: 0\r\n\r\n')
      }
    })
    cleanups.push(badStatusProxy.close)

    await expect(
      fetchWithNodeEnvProxy('http://bad-status.example.invalid/test', undefined, {
        HTTP_PROXY: `http://127.0.0.1:${badStatusProxy.port}`
      })
    ).rejects.toThrow()

    const hangingProxy = await startProxy({ hangConnect: true })
    cleanups.push(hangingProxy.close)
    const abort = new AbortController()
    const pending = fetchWithNodeEnvProxy(
      'https://hung.example.invalid/test',
      { signal: abort.signal },
      { HTTPS_PROXY: `http://127.0.0.1:${hangingProxy.port}` }
    )
    abort.abort(new Error('cancelled'))
    await expect(pending).rejects.toThrow('cancelled')
  })
})
