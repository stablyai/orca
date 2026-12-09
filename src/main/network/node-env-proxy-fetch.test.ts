import { generateKeyPairSync, sign } from 'node:crypto'
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse
} from 'node:http'
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https'
import {
  connect as netConnect,
  createServer as createNetServer,
  isIP,
  type Server as NetServer,
  type Socket
} from 'node:net'
import * as tls from 'node:tls'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchGoogleIdentity } from '../antigravity/google-userinfo-identity'
import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { setMainHttpClient } from './http-client'
import { fetchWithNodeEnvProxy } from './node-env-proxy-fetch'

function tlv(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts)
  const len: number[] = []
  if (body.length < 0x80) {
    len.push(body.length)
  } else {
    for (let rem = body.length; rem > 0; rem >>= 8) {
      len.unshift(rem & 0xff)
    }
    len.unshift(0x80 | len.length)
  }
  return Buffer.concat([Buffer.from([tag, ...len]), body])
}

function derOid(oid: string): Buffer {
  const parts = oid.split('.').map(Number)
  const out = [parts[0]! * 40 + parts[1]!]
  for (const value of parts.slice(2)) {
    const enc = [value & 0x7f]
    for (let rem = value >> 7; rem > 0; rem >>= 7) {
      enc.unshift((rem & 0x7f) | 0x80)
    }
    out.push(...enc)
  }
  return tlv(0x06, Buffer.from(out))
}

function createSelfSignedCertForHost(host: string): { key: string; cert: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const ecdsaSha256 = tlv(0x30, derOid('1.2.840.10045.4.3.2'))
  const cn = tlv(0x30, tlv(0x31, tlv(0x30, derOid('2.5.4.3'), tlv(0x0c, Buffer.from(host)))))
  const sanEntry =
    isIP(host) === 4
      ? tlv(0x87, Buffer.from(host.split('.').map(Number)))
      : tlv(0x82, Buffer.from(host, 'ascii'))
  const extensions = tlv(
    0x30,
    tlv(
      0x30,
      derOid('2.5.29.19'),
      Buffer.from([0x01, 0x01, 0xff]),
      tlv(0x04, tlv(0x30, Buffer.from([0x01, 0x01, 0xff])))
    ),
    tlv(0x30, derOid('2.5.29.17'), tlv(0x04, tlv(0x30, sanEntry)))
  )
  const tbs = tlv(
    0x30,
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    tlv(0x02, Buffer.from([1])),
    ecdsaSha256,
    cn,
    tlv(
      0x30,
      tlv(0x17, Buffer.from('200101000000Z', 'ascii')),
      tlv(0x17, Buffer.from('491231235959Z', 'ascii'))
    ),
    cn,
    publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, extensions)
  )
  const certDer = tlv(
    0x30,
    tbs,
    ecdsaSha256,
    tlv(0x03, Buffer.from([0]), sign('sha256', tbs, privateKey))
  )
  const pemBody = certDer
    .toString('base64')
    .match(/.{1,64}/g)!
    .join('\n')
  return {
    key: String(privateKey.export({ type: 'pkcs8', format: 'pem' })),
    cert: `-----BEGIN CERTIFICATE-----\n${pemBody}\n-----END CERTIFICATE-----\n`
  }
}

function listeningPort(server: NetServer): number {
  const address = server.address()
  if (address === null || typeof address === 'string') {
    throw new Error('Expected TCP server address')
  }
  return address.port
}

async function closeServer(
  server: Server | HttpsServer | NetServer,
  sockets: Set<Socket>
): Promise<void> {
  for (const socket of sockets) {
    socket.destroy()
  }
  await new Promise<void>((resolve) => {
    server.close(() => resolve())
  })
}

async function startHttpsOrigin(
  host: string,
  handler: (req: IncomingMessage, res: ServerResponse) => void
): Promise<{ port: number; cert: string; close: () => Promise<void> }> {
  const { key, cert } = createSelfSignedCertForHost(host)
  const sockets = new Set<Socket>()
  const server = createHttpsServer({ key, cert }, handler)
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: listeningPort(server),
    cert,
    close: () => closeServer(server, sockets)
  }
}

type RecordedConnect = {
  url: string
  host: string | undefined
  proxyAuthorization: string | undefined
}

type RecordedHttpProxyRequest = {
  method: string | undefined
  url: string | undefined
  host: string | undefined
  userAgent: string | undefined
  authorization: string | undefined
  cookie: string | undefined
  proxyAuthorization: string | undefined
  contentType: string | undefined
  body: string
}

async function startProxyServer(options: {
  connectForwardPort?: number
  hangConnect?: boolean
  onHttpRequest?: (
    req: IncomingMessage,
    res: ServerResponse,
    recorded: RecordedHttpProxyRequest
  ) => void
}): Promise<{
  port: number
  connects: RecordedConnect[]
  httpRequests: RecordedHttpProxyRequest[]
  firstConnect: Promise<void>
  clientSocketCloses: Promise<void>[]
  close: () => Promise<void>
}> {
  const connects: RecordedConnect[] = []
  const httpRequests: RecordedHttpProxyRequest[] = []
  const clientSocketCloses: Promise<void>[] = []
  const sockets = new Set<Socket>()
  let resolveFirstConnect!: () => void
  const firstConnect = new Promise<void>((resolve) => {
    resolveFirstConnect = resolve
  })

  const server = createHttpServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const recorded: RecordedHttpProxyRequest = {
        method: req.method,
        url: req.url,
        host: req.headers.host,
        userAgent: req.headers['user-agent'],
        authorization: req.headers.authorization,
        cookie: req.headers.cookie,
        proxyAuthorization: req.headers['proxy-authorization'],
        contentType: req.headers['content-type'],
        body: Buffer.concat(chunks).toString('utf8')
      }
      httpRequests.push(recorded)
      if (options.onHttpRequest) {
        options.onHttpRequest(req, res, recorded)
      } else {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true }))
      }
    })
  })

  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })

  server.on('connect', (req: IncomingMessage, clientSocket: Socket, head: Buffer) => {
    sockets.add(clientSocket)
    clientSocketCloses.push(
      new Promise<void>((resolve) => {
        clientSocket.once('close', () => {
          sockets.delete(clientSocket)
          resolve()
        })
      })
    )
    connects.push({
      url: req.url ?? '',
      host: req.headers.host,
      proxyAuthorization: req.headers['proxy-authorization']
    })
    resolveFirstConnect()

    if (options.hangConnect) {
      // http.Server uses allowHalfOpen=true; resume + destroy on FIN so clientSocketCloses observes client teardown.
      clientSocket.once('end', () => clientSocket.destroy())
      clientSocket.resume()
      return
    }
    const targetPort = options.connectForwardPort
    if (!targetPort) {
      clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
      return
    }
    const upstream = netConnect(targetPort, '127.0.0.1', () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length > 0) {
        upstream.write(head)
      }
      upstream.pipe(clientSocket)
      clientSocket.pipe(upstream)
    })
    sockets.add(upstream)
    upstream.once('close', () => sockets.delete(upstream))
    upstream.on('error', () => clientSocket.destroy())
    clientSocket.on('error', () => upstream.destroy())
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: listeningPort(server),
    connects,
    httpRequests,
    firstConnect,
    clientSocketCloses,
    close: () => closeServer(server, sockets)
  }
}

const cleanups: (() => Promise<void> | void)[] = []

function trustTestCert(cert: string): void {
  const original = tls.getCACertificates('default')
  tls.setDefaultCACertificates([...original, cert])
  cleanups.push(() => {
    tls.setDefaultCACertificates(original)
  })
}

afterEach(async () => {
  setMainHttpClient(null)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  while (cleanups.length > 0) {
    await cleanups.pop()!()
  }
})

describe('fetchWithNodeEnvProxy', () => {
  it('tunnels fetchGoogleIdentity through HTTPS_PROXY with Proxy-Authorization without leaking proxy credentials to origin', async () => {
    const receivedHeaders: Record<string, string | string[] | undefined>[] = []
    const origin = await startHttpsOrigin('openidconnect.googleapis.com', (req, res) => {
      receivedHeaders.push(req.headers)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          sub: 'google-sub-42',
          email: 'headless@example.invalid',
          email_verified: true
        })
      )
    })
    cleanups.push(origin.close)
    trustTestCert(origin.cert)

    const proxy = await startProxyServer({ connectForwardPort: origin.port })
    cleanups.push(proxy.close)

    vi.stubEnv('HTTPS_PROXY', `http://proxy-user:p%40ss@127.0.0.1:${proxy.port}`)
    vi.stubEnv('https_proxy', '')
    vi.stubEnv('NO_PROXY', '')
    vi.stubEnv('no_proxy', '')
    setMainHttpClient(null)

    const identity = await fetchGoogleIdentity('test-access-token')
    expect(identity).toEqual({
      issuer: 'https://accounts.google.com',
      subject: 'google-sub-42',
      email: 'headless@example.invalid'
    })
    expect(proxy.connects).toEqual([
      {
        url: 'openidconnect.googleapis.com:443',
        host: 'openidconnect.googleapis.com:443',
        proxyAuthorization: `Basic ${Buffer.from('proxy-user:p@ss').toString('base64')}`
      }
    ])
    expect(receivedHeaders).toHaveLength(1)
    expect(receivedHeaders[0]?.authorization).toBe('Bearer test-access-token')
    expect(receivedHeaders[0]?.['user-agent']).toBe('node')
    expect(receivedHeaders[0]?.['proxy-authorization']).toBeUndefined()
  })

  it('bypasses proxy and delegates directly to globalThis.fetch when NO_PROXY matches', async () => {
    const proxy = await startProxyServer({})
    cleanups.push(proxy.close)
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('direct-ok', { status: 200 }))

    const response = await fetchWithNodeEnvProxy(
      'https://bypass.example.test/health',
      { method: 'GET' },
      {
        HTTPS_PROXY: `http://127.0.0.1:${proxy.port}`,
        NO_PROXY: 'bypass.example.test'
      }
    )
    expect(await response.text()).toBe('direct-ok')
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(proxy.connects).toEqual([])
    expect(proxy.httpRequests).toEqual([])
  })

  it('rejects 3xx redirects when redirect is error and follows cross-origin redirects stripping sensitive headers', async () => {
    const origin = await startHttpsOrigin('redirect.example.test', (_req, res) => {
      res.writeHead(302, { location: 'https://other.example.test/next' })
      res.end('redirecting')
    })
    cleanups.push(origin.close)
    trustTestCert(origin.cert)

    const proxy = await startProxyServer({
      connectForwardPort: origin.port,
      onHttpRequest: (_req, res, recorded) => {
        if (recorded.url === 'http://origin-a.example.test/start') {
          res.writeHead(302, { location: 'http://origin-b.example.test/final' })
          res.end('moved')
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            authorization: recorded.authorization ?? null,
            cookie: recorded.cookie ?? null,
            host: recorded.host ?? null
          })
        )
      }
    })
    cleanups.push(proxy.close)

    const env = {
      HTTPS_PROXY: `http://127.0.0.1:${proxy.port}`,
      HTTP_PROXY: `http://u:p@127.0.0.1:${proxy.port}`
    }

    await expect(
      fetchWithNodeEnvProxy('https://redirect.example.test/start', { redirect: 'error' }, env)
    ).rejects.toThrow(TypeError)
    await expect(proxy.clientSocketCloses[0]).resolves.toBeUndefined()

    const manual = await fetchWithNodeEnvProxy(
      'https://redirect.example.test/start',
      { redirect: 'manual' },
      env
    )
    expect(manual.status).toBe(302)
    expect(manual.headers.get('location')).toBe('https://other.example.test/next')
    await cancelUnreadResponseBody(manual)

    const followed = await fetchWithNodeEnvProxy(
      'http://origin-a.example.test/start',
      {
        headers: {
          Authorization: 'Bearer secret-token',
          Cookie: 'session=abc'
        }
      },
      env
    )
    expect(followed.status).toBe(200)
    expect(await followed.json()).toEqual({
      authorization: null,
      cookie: null,
      host: 'origin-b.example.test'
    })
    expect(proxy.httpRequests[0]?.authorization).toBe('Bearer secret-token')
    expect(proxy.httpRequests[0]?.cookie).toBe('session=abc')
    expect(proxy.httpRequests[0]?.proxyAuthorization).toBe(
      `Basic ${Buffer.from('u:p').toString('base64')}`
    )
    expect(proxy.httpRequests[1]?.authorization).toBeUndefined()
    expect(proxy.httpRequests[1]?.cookie).toBeUndefined()
  })

  it('forwards HTTP_PROXY POST bodies, handles 204 null-body responses, and cancels unread bodies cleanly', async () => {
    const proxy = await startProxyServer({
      onHttpRequest: (_req, res, recorded) => {
        if (recorded.url === 'http://plain.example.test/no-content') {
          res.writeHead(204)
          res.end()
          return
        }
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.end(`echo:${recorded.body}`)
      }
    })
    cleanups.push(proxy.close)

    const env = { HTTP_PROXY: `http://127.0.0.1:${proxy.port}` }

    const post = await fetchWithNodeEnvProxy(
      'http://plain.example.test/submit#ignored-fragment',
      { method: 'POST', body: 'hello-proxy', headers: { 'content-type': 'text/plain' } },
      env
    )
    expect(post.status).toBe(200)
    expect(await post.text()).toBe('echo:hello-proxy')
    expect(proxy.httpRequests[0]?.url).toBe('http://plain.example.test/submit')
    expect(proxy.httpRequests[0]?.host).toBe('plain.example.test')

    const empty = await fetchWithNodeEnvProxy('http://plain.example.test/no-content', {}, env)
    expect(empty.status).toBe(204)
    expect(empty.body).toBeNull()

    const unread = await fetchWithNodeEnvProxy(
      'http://plain.example.test/unread',
      { method: 'POST', body: 'discard-me' },
      env
    )
    await cancelUnreadResponseBody(unread)
  })

  it('aborts an in-flight proxied request via AbortSignal and destroys the tunnel socket', async () => {
    const proxy = await startProxyServer({ hangConnect: true })
    cleanups.push(proxy.close)

    const controller = new AbortController()
    const abortError = new Error('user-cancelled-request')
    const pending = fetchWithNodeEnvProxy(
      'https://slow.example.test/userinfo',
      { signal: controller.signal },
      { HTTPS_PROXY: `http://127.0.0.1:${proxy.port}` }
    )
    await proxy.firstConnect
    controller.abort(abortError)

    await expect(pending).rejects.toBe(abortError)
    await expect(proxy.clientSocketCloses[0]).resolves.toBeUndefined()
  })

  it('supplies default node User-Agent when omitted and preserves explicit caller User-Agent', async () => {
    const proxy = await startProxyServer({})
    cleanups.push(proxy.close)
    const env = { HTTP_PROXY: `http://127.0.0.1:${proxy.port}` }

    const defaultUa = await fetchWithNodeEnvProxy('http://ua.example.test/default', {}, env)
    expect(defaultUa.status).toBe(200)
    await cancelUnreadResponseBody(defaultUa)

    const explicitUa = await fetchWithNodeEnvProxy(
      'http://ua.example.test/explicit',
      { headers: { 'User-Agent': 'custom-client/1.0' } },
      env
    )
    expect(explicitUa.status).toBe(200)
    await cancelUnreadResponseBody(explicitUa)

    expect(proxy.httpRequests[0]?.userAgent).toBe('node')
    expect(proxy.httpRequests[1]?.userAgent).toBe('custom-client/1.0')
  })

  it('rejects cleanly without hanging when upstream returns a non-standard HTTP status code', async () => {
    const sockets = new Set<Socket>()
    const rawServer = createNetServer((socket) => {
      sockets.add(socket)
      socket.once('close', () => sockets.delete(socket))
      let buffer = ''
      socket.on('data', (chunk) => {
        buffer += chunk.toString('latin1')
        if (buffer.includes('\r\n\r\n')) {
          socket.end('HTTP/1.1 600 Custom\r\nContent-Length: 0\r\n\r\n')
        }
      })
    })
    await new Promise<void>((resolve) => rawServer.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => closeServer(rawServer, sockets))

    await expect(
      fetchWithNodeEnvProxy(
        'http://nonstandard.example.test/status',
        {},
        { HTTP_PROXY: `http://127.0.0.1:${listeningPort(rawServer)}` }
      )
    ).rejects.toThrow(RangeError)
  })

  it('preserves HEAD across a 303 redirect while still rewriting POST to GET', async () => {
    const proxy = await startProxyServer({
      onHttpRequest: (_req, res, recorded) => {
        if (recorded.url === 'http://redirect303.example.test/start') {
          res.writeHead(303, { location: 'http://redirect303.example.test/target' })
          res.end()
          return
        }
        res.writeHead(200, {
          'content-length': '1234',
          'x-target-method': recorded.method ?? '',
          'x-target-content-type': recorded.contentType ?? ''
        })
        if (recorded.method === 'HEAD') {
          res.end()
        } else {
          res.end('target-body')
        }
      }
    })
    cleanups.push(proxy.close)
    const env = { HTTP_PROXY: `http://127.0.0.1:${proxy.port}` }

    const headResponse = await fetchWithNodeEnvProxy(
      'http://redirect303.example.test/start',
      { method: 'HEAD' },
      env
    )
    expect(headResponse.status).toBe(200)
    expect(headResponse.headers.get('content-length')).toBe('1234')
    expect(headResponse.headers.get('x-target-method')).toBe('HEAD')
    expect(headResponse.body).toBeNull()

    const postResponse = await fetchWithNodeEnvProxy(
      'http://redirect303.example.test/start',
      { method: 'POST', body: 'payload', headers: { 'content-type': 'text/plain' } },
      env
    )
    expect(postResponse.status).toBe(200)
    expect(postResponse.headers.get('x-target-method')).toBe('GET')
    expect(postResponse.headers.get('x-target-content-type')).toBe('')
    await cancelUnreadResponseBody(postResponse)

    expect(proxy.httpRequests.map((req) => [req.method, req.url, req.body])).toEqual([
      ['HEAD', 'http://redirect303.example.test/start', ''],
      ['HEAD', 'http://redirect303.example.test/target', ''],
      ['POST', 'http://redirect303.example.test/start', 'payload'],
      ['GET', 'http://redirect303.example.test/target', '']
    ])
  })
})
