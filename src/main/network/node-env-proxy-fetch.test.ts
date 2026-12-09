import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse
} from 'node:http'
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https'
import { connect as netConnect, type Socket } from 'node:net'
import * as tls from 'node:tls'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchGoogleIdentity } from '../antigravity/google-userinfo-identity'
import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { setMainHttpClient } from './http-client'
import { fetchWithNodeEnvProxy as proxyFetch } from './node-env-proxy-fetch'
import { createSelfSignedCertForHost } from './node-env-proxy-fetch.test-fixture'

type Cleanups = (() => Promise<void> | void)[]

function listen(server: Server | HttpsServer, cleanups: Cleanups): Promise<number> {
  const sockets = new Set<Socket>()
  server.on('connection', (s) => {
    sockets.add(s)
    s.once('close', () => sockets.delete(s))
  })
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (!addr || typeof addr === 'string') {
        reject(new Error('Expected TCP address'))
        return
      }
      cleanups.push(() => {
        sockets.forEach((s) => s.destroy())
        return new Promise<void>((done) => server.close(() => done()))
      })
      resolve(addr.port)
    })
  })
}

async function startProxy(
  cleanups: Cleanups,
  opts: {
    forwardPort?: number
    hangConnect?: boolean
    onHttp?: (req: IncomingMessage, res: ServerResponse) => void
  }
) {
  const connects: { url: string; auth: string | undefined }[] = []
  const httpReqs: (string | undefined)[][] = []
  const first = Promise.withResolvers<void>()
  const closed = Promise.withResolvers<void>()
  const server = createHttpServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      const h = req.headers
      httpReqs.push([
        req.method,
        req.url,
        h.authorization,
        h.cookie,
        h['content-type'],
        Buffer.concat(chunks).toString()
      ])
      if (opts.onHttp) {
        opts.onHttp(req, res)
      } else {
        res.writeHead(200).end('ok')
      }
    })
  })
  server.on('connect', (req, sock: Socket, head) => {
    connects.push({ url: req.url ?? '', auth: req.headers['proxy-authorization'] })
    first.resolve()
    sock.once('close', () => closed.resolve())
    if (opts.hangConnect || !opts.forwardPort) {
      sock.once('end', () => sock.destroy())
      sock.resume()
      return
    }
    const up = netConnect(opts.forwardPort, '127.0.0.1', () => {
      sock.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length > 0) {
        up.write(head)
      }
      up.pipe(sock)
      sock.pipe(up)
    })
    up.on('error', () => sock.destroy())
    sock.on('error', () => up.destroy())
  })
  return {
    port: await listen(server, cleanups),
    connects,
    httpReqs,
    firstConnect: first.promise,
    connectClosed: closed.promise
  }
}

describe('fetchWithNodeEnvProxy', () => {
  const cleanups: Cleanups = []
  afterEach(async () => {
    vi.unstubAllEnvs()
    setMainHttpClient(null)
    while (cleanups.length > 0) {
      await cleanups.pop()!()
    }
  })

  it('tunnels HTTPS Google userinfo via HTTPS_PROXY with Basic auth, User-Agent, and redirect: error', async () => {
    let hdrs: IncomingMessage['headers'] = {}
    let redirect = false
    const { key, cert } = createSelfSignedCertForHost('openidconnect.googleapis.com')
    const originPort = await listen(
      createHttpsServer({ key, cert }, (req, res) => {
        hdrs = req.headers
        if (redirect) {
          res.writeHead(302, { location: 'https://other.invalid/steal' }).end()
          return
        }
        const claims = { sub: 'sub-1', email: 'headless@example.invalid', email_verified: true }
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(claims))
      }),
      cleanups
    )
    const defaultCas = tls.getCACertificates('default')
    tls.setDefaultCACertificates([...defaultCas, cert])
    cleanups.push(() => tls.setDefaultCACertificates(defaultCas))
    const proxy = await startProxy(cleanups, { forwardPort: originPort })

    for (const k of [
      'https_proxy',
      'HTTP_PROXY',
      'http_proxy',
      'ALL_PROXY',
      'all_proxy',
      'NO_PROXY',
      'no_proxy'
    ]) {
      vi.stubEnv(k, '')
    }
    vi.stubEnv('HTTPS_PROXY', `http://alice%40corp:s3cr%3At@127.0.0.1:${proxy.port}`)

    expect(await fetchGoogleIdentity('tok-123')).toEqual({
      issuer: 'https://accounts.google.com',
      subject: 'sub-1',
      email: 'headless@example.invalid'
    })
    const auth = `Basic ${Buffer.from('alice@corp:s3cr:t').toString('base64')}`
    expect(proxy.connects).toEqual([{ url: 'openidconnect.googleapis.com:443', auth }])
    expect([hdrs['proxy-authorization'], hdrs.authorization, Boolean(hdrs['user-agent'])]).toEqual([
      undefined,
      'Bearer tok-123',
      true
    ])

    redirect = true
    await expect(fetchGoogleIdentity('tok-123')).rejects.toThrow('Could not reach Google')
    expect(proxy.connects).toHaveLength(2)
  })

  it('strips cross-origin auth, preserves HEAD on 303, snapshots bodies, decodes gzip/empty gzip, and sets url/redirected', async () => {
    const [startUrl, targetUrl, extUrl, gzUrl, gzEmpty] = [
      'http://a.invalid/start',
      'http://b.invalid/target',
      'http://ext.invalid/file',
      'http://gz.invalid/json',
      'http://gz.invalid/empty'
    ]
    const proxy = await startProxy(cleanups, {
      onHttp: (req, res) => {
        if (req.url === startUrl) {
          res.writeHead(303, { location: targetUrl }).end()
        } else if (req.url === gzUrl) {
          res
            .writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' })
            .end(gzipSync('{"ok":true}'))
        } else if (req.url === gzEmpty) {
          res.writeHead(200, { 'content-encoding': 'gzip', 'content-length': '0' }).end()
        } else {
          res
            .writeHead(200, { 'content-type': 'text/plain' })
            .end(req.method === 'HEAD' ? '' : 'ok')
        }
      }
    })
    const directPort = await listen(
      createHttpServer((req, res) =>
        res.writeHead(req.method === 'POST' ? 307 : 302, { location: extUrl }).end()
      ),
      cleanups
    )
    const env = { HTTP_PROXY: `http://u:p@127.0.0.1:${proxy.port}`, NO_PROXY: '127.0.0.1' }

    const headRes = await proxyFetch(
      startUrl,
      { method: 'HEAD', headers: { Authorization: 'Bearer s', Cookie: 'c=1' } },
      env
    )
    expect([headRes.status, headRes.url, headRes.redirected]).toEqual([200, targetUrl, true])
    await cancelUnreadResponseBody(headRes)
    expect(
      await (
        await proxyFetch(
          startUrl,
          { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'p' },
          env
        )
      ).text()
    ).toBe('ok')

    const mutable = new TextEncoder().encode('orig')
    const directPending = proxyFetch(
      `http://127.0.0.1:${directPort}/r`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer l', 'Content-Type': 'text/plain' },
        body: mutable
      },
      env
    )
    mutable.fill(0x58)
    const directRes = await directPending
    expect([await directRes.text(), directRes.url, directRes.redirected]).toEqual([
      'ok',
      extUrl,
      true
    ])

    const gzRes = await proxyFetch(gzUrl, { headers: { 'Accept-Encoding': 'gzip' } }, env)
    expect([
      gzRes.headers.get('content-encoding'),
      gzRes.url,
      gzRes.redirected,
      await gzRes.json()
    ]).toEqual([null, gzUrl, false, { ok: true }])
    expect(
      await (await proxyFetch(gzEmpty, { headers: { 'Accept-Encoding': 'gzip' } }, env)).text()
    ).toBe('')

    expect(proxy.httpReqs.slice(0, 5)).toEqual([
      ['HEAD', startUrl, 'Bearer s', 'c=1', undefined, ''],
      ['HEAD', targetUrl, undefined, undefined, undefined, ''],
      ['POST', startUrl, undefined, undefined, 'text/plain', 'p'],
      ['GET', targetUrl, undefined, undefined, undefined, ''],
      ['POST', extUrl, undefined, undefined, 'text/plain', 'orig']
    ])
  })

  it('settles on bad status, closes in-flight CONNECT sockets on abort, and cancels stalled upload streams', async () => {
    const proxy = await startProxy(cleanups, {
      hangConnect: true,
      onHttp: (_req, res) => res.socket?.end('HTTP/1.1 600 Bad\r\nContent-Length: 0\r\n\r\n')
    })
    const env = {
      HTTP_PROXY: `http://127.0.0.1:${proxy.port}`,
      HTTPS_PROXY: `http://127.0.0.1:${proxy.port}`
    }
    await expect(proxyFetch('http://bad.invalid/', undefined, env)).rejects.toThrow()

    const cAbort = new AbortController()
    const cPending = proxyFetch('https://hung.invalid/', { signal: cAbort.signal }, env)
    await proxy.firstConnect
    cAbort.abort(new Error('cancelled-connect'))
    await expect(cPending).rejects.toThrow('cancelled-connect')
    await proxy.connectClosed

    let streamCancelled = false
    const sAbort = new AbortController()
    const init: RequestInit & { duplex: 'half' } = {
      method: 'POST',
      body: new ReadableStream<Uint8Array>({
        cancel() {
          streamCancelled = true
        }
      }),
      signal: sAbort.signal,
      duplex: 'half'
    }
    const uPending = proxyFetch('http://up.invalid/', init, env)
    sAbort.abort(new Error('cancelled-upload'))
    await expect(uPending).rejects.toThrow('cancelled-upload')
    expect(streamCancelled).toBe(true)
  })
})
