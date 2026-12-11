import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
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
import { createProxyCaTempDir, createProxyCaTestPki } from './__fixtures__/proxy-ca-fixtures'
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
    let originRequests = 0
    const { key, cert } = createSelfSignedCertForHost('openidconnect.googleapis.com')
    const originPort = await listen(
      createHttpsServer({ key, cert }, (req, res) => {
        originRequests += 1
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
    expect(originRequests).toBe(2)
    expect(proxy.connects.every((c) => c.url === 'openidconnect.googleapis.com:443')).toBe(true)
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

  it('isolates pooled tunnels by proxy credentials, keeps warm tunnels intact when another CONNECT aborts, and retries stale GET without replaying POST', async () => {
    let originRequests = 0
    let dropNext = false
    let nextConnId = 0
    const connIds = new WeakMap<Socket, number>()
    const { key, cert } = createSelfSignedCertForHost('pool.example.test')
    const originPort = await listen(
      createHttpsServer({ key, cert }, (req, res) => {
        originRequests += 1
        let connId = connIds.get(req.socket)
        if (connId === undefined) {
          connId = ++nextConnId
          connIds.set(req.socket, connId)
        }
        if (dropNext) {
          dropNext = false
          req.socket.destroy()
          return
        }
        res
          .writeHead(200, { 'content-type': 'text/plain' })
          .end(`conn-${connId}:req-${originRequests}`)
      }),
      cleanups
    )
    const defaultCas = tls.getCACertificates('default')
    tls.setDefaultCACertificates([...defaultCas, cert])
    cleanups.push(() => tls.setDefaultCACertificates(defaultCas))

    const connects: { url: string; auth: string | undefined }[] = []
    const hungStarted = Promise.withResolvers<void>()
    const hungClosed = Promise.withResolvers<void>()
    const proxyServer = createHttpServer((_req, res) => res.writeHead(405).end())
    proxyServer.on('connect', (req, sock: Socket, head) => {
      connects.push({ url: req.url ?? '', auth: req.headers['proxy-authorization'] })
      if (req.url === 'hung.example.test:443') {
        hungStarted.resolve()
        sock.once('end', () => sock.destroy())
        sock.once('close', () => hungClosed.resolve())
        sock.resume()
        return
      }
      const up = netConnect(originPort, '127.0.0.1', () => {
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
    const proxyPort = await listen(proxyServer, cleanups)

    const aliceEnv = { HTTPS_PROXY: `http://alice:secret@127.0.0.1:${proxyPort}` }
    const bobEnv = { HTTPS_PROXY: `http://bob:other@127.0.0.1:${proxyPort}` }

    // Warm Alice's tunnel, then abort an unrelated hanging CONNECT on the same proxy.
    expect(
      await (await proxyFetch('https://pool.example.test/a1', undefined, aliceEnv)).text()
    ).toBe('conn-1:req-1')
    const abortCtrl = new AbortController()
    const hungReq = proxyFetch('https://hung.example.test/', { signal: abortCtrl.signal }, aliceEnv)
    await hungStarted.promise
    abortCtrl.abort(new Error('cancel-hung'))
    await expect(hungReq).rejects.toThrow('cancel-hung')
    await hungClosed.promise

    // Alice's warm tunnel survived the aborted CONNECT on the same proxy.
    expect(
      await (await proxyFetch('https://pool.example.test/a2', undefined, aliceEnv)).text()
    ).toBe('conn-1:req-2')

    // Different proxy credentials to the same proxy and target must open a separate tunnel.
    expect(await (await proxyFetch('https://pool.example.test/b1', undefined, bobEnv)).text()).toBe(
      'conn-2:req-3'
    )
    expect(connects.at(-1)).toEqual({
      url: 'pool.example.test:443',
      auth: `Basic ${Buffer.from('bob:other').toString('base64')}`
    })

    // Idempotent GET retries once on a fresh tunnel if the reused socket resets before headers.
    dropNext = true
    expect(
      await (await proxyFetch('https://pool.example.test/stale-get', undefined, aliceEnv)).text()
    ).toBe('conn-3:req-5')

    // Non-idempotent POST is never replayed when a reused socket resets.
    dropNext = true
    await expect(
      proxyFetch(
        'https://pool.example.test/stale-post',
        { method: 'POST', body: 'mutation' },
        aliceEnv
      )
    ).rejects.toThrow(/hang up|ECONNRESET/i)
    expect(originRequests).toBe(6)
  })

  it('validates TLS against a configured proxy CA only for proxied traffic and rejects mismatched, expired, or bypassed hosts', async () => {
    const pki = createProxyCaTestPki()
    const dir = createProxyCaTempDir('orca-node-proxy-ca-')
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const proxyCaPath = join(dir, 'proxy-ca.pem')
    const unrelatedCaPath = join(dir, 'unrelated-ca.pem')
    writeFileSync(proxyCaPath, pki.proxyCa.cert)
    writeFileSync(unrelatedCaPath, pki.unrelatedCa.cert)

    const validOriginPort = await listen(
      createHttpsServer({ key: pki.leaf.key, cert: pki.leaf.cert }, (_req, res) => {
        res.writeHead(200).end('proxied-ok')
      }),
      cleanups
    )
    const expiredOriginPort = await listen(
      createHttpsServer({ key: pki.expiredLeaf.key, cert: pki.expiredLeaf.cert }, (_req, res) => {
        res.writeHead(200).end('expired-should-fail')
      }),
      cleanups
    )
    const directIpOriginPort = await listen(
      createHttpsServer({ key: pki.ipLeaf.key, cert: pki.ipLeaf.cert }, (_req, res) => {
        res.writeHead(200).end('direct-should-fail')
      }),
      cleanups
    )

    const validProxy = await startProxy(cleanups, { forwardPort: validOriginPort })
    const expiredProxy = await startProxy(cleanups, { forwardPort: expiredOriginPort })

    // Positive: valid chain signed by configured proxy CA succeeds without touching the global trust store.
    const okRes = await proxyFetch(
      'https://api.example.com/oauth',
      undefined,
      { HTTPS_PROXY: `http://127.0.0.1:${validProxy.port}` },
      { proxyCaPath }
    )
    expect(await okRes.text()).toBe('proxied-ok')

    // Negative: wrong CA configured does not sign the presented chain.
    await expect(
      proxyFetch(
        'https://api.example.com/oauth',
        undefined,
        { HTTPS_PROXY: `http://127.0.0.1:${validProxy.port}` },
        { proxyCaPath: unrelatedCaPath }
      )
    ).rejects.toThrow(/unable to verify|self[- ]signed/i)

    // Negative: hostname mismatch is still rejected even when signed by the configured proxy CA.
    await expect(
      proxyFetch(
        'https://wrong.example.com/oauth',
        undefined,
        { HTTPS_PROXY: `http://127.0.0.1:${validProxy.port}` },
        { proxyCaPath }
      )
    ).rejects.toThrow(/hostname|altnames|does not match/i)

    // Negative: expired certificate is rejected even when signed by the configured proxy CA.
    await expect(
      proxyFetch(
        'https://api.example.com/oauth',
        undefined,
        { HTTPS_PROXY: `http://127.0.0.1:${expiredProxy.port}` },
        { proxyCaPath }
      )
    ).rejects.toThrow(/expired/i)

    // Negative: bypassed DIRECT connection (NO_PROXY) must NOT trust the configured proxy CA.
    await expect(
      proxyFetch(
        `https://127.0.0.1:${directIpOriginPort}/direct`,
        undefined,
        { HTTPS_PROXY: `http://127.0.0.1:${validProxy.port}`, NO_PROXY: '127.0.0.1' },
        { proxyCaPath }
      )
    ).rejects.toThrow(/fetch failed|unable to verify|self[- ]signed/i)
  })
})
