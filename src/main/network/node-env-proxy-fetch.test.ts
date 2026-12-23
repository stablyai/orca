import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse
} from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { connect as netConnect, type Socket } from 'node:net'
import * as tls from 'node:tls'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { resolveEnvProxyDecisionForUrl } from '../../shared/network/websocket/env-proxy-websocket-agent'
import { getMainHttpClient, setMainHttpClient } from './http-client'
import { fetchWithNodeEnvProxy as proxyFetch } from './node-env-proxy-fetch'
import {
  type Cleanups,
  createSelfSignedCertForHost,
  listen
} from './node-env-proxy-fetch.test-fixture'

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

  it('fences a pending POST but lets a submitted rotation follow its redirect', async () => {
    let active = true
    const proxy = await startProxy(cleanups, {
      onHttp: (req, res) => {
        active = false
        if (req.url?.endsWith('/token')) {
          res.writeHead(307, { location: '/rotated' }).end()
        } else {
          res.end('rotated')
        }
      }
    })
    vi.stubEnv('http_proxy', `http://127.0.0.1:${proxy.port}`)
    vi.stubEnv('no_proxy', 'localhost')
    const refresh = () =>
      getMainHttpClient().fetch('http://provider.invalid/token', {
        method: 'POST',
        body: 'refresh',
        beforeSend: () => {
          if (!active) {
            throw new Error('fenced')
          }
        }
      })

    const pending = refresh()
    active = false
    await expect(pending).rejects.toThrow('fenced')
    expect(proxy.httpReqs).toHaveLength(0)

    active = true
    expect(await (await refresh()).text()).toBe('rotated')
    expect(proxy.httpReqs.map(([method, url]) => [method, url])).toEqual([
      ['POST', 'http://provider.invalid/token'],
      ['POST', 'http://provider.invalid/rotated']
    ])
  })

  it('tunnels HTTPS requests via HTTPS_PROXY with Basic auth, User-Agent, and redirect: error', async () => {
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

    const response = await getMainHttpClient().fetch(
      'https://openidconnect.googleapis.com/v1/userinfo',
      {
        headers: { Authorization: 'Bearer tok-123' },
        redirect: 'error'
      }
    )
    expect(await response.json()).toEqual({
      sub: 'sub-1',
      email: 'headless@example.invalid',
      email_verified: true
    })
    const auth = `Basic ${Buffer.from('alice@corp:s3cr:t').toString('base64')}`
    expect(proxy.connects).toEqual([{ url: 'openidconnect.googleapis.com:443', auth }])
    expect([hdrs['proxy-authorization'], hdrs.authorization, Boolean(hdrs['user-agent'])]).toEqual([
      undefined,
      'Bearer tok-123',
      true
    ])

    redirect = true
    await expect(
      getMainHttpClient().fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: 'Bearer tok-123' },
        redirect: 'error'
      })
    ).rejects.toThrow()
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

  it('bypasses runtime env-proxy fetch via node:http(s) on fetchDirect and NO_PROXY-exempt hops', async () => {
    const { key, cert } = createSelfSignedCertForHost('127.0.0.1')
    const httpsOriginPort = await listen(
      createHttpsServer({ key, cert }, (req, res) => {
        res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ path: req.url, auth: req.headers.authorization }))
      }),
      cleanups
    )
    const defaultCas = tls.getCACertificates('default')
    tls.setDefaultCACertificates([...defaultCas, cert])
    cleanups.push(() => tls.setDefaultCACertificates(defaultCas))

    const trapProxy = await startProxy(cleanups, {})
    const claudeProxy = await startProxy(cleanups, {
      onHttp: (_req, res) =>
        res.writeHead(302, { location: `https://127.0.0.1:${httpsOriginPort}/redirected` }).end()
    })
    vi.stubEnv('NODE_USE_ENV_PROXY', '1')
    vi.stubEnv('HTTPS_PROXY', `http://127.0.0.1:${trapProxy.port}`)
    vi.stubEnv('HTTP_PROXY', `http://127.0.0.1:${trapProxy.port}`)
    vi.stubEnv('NO_PROXY', '')
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('globalThis.fetch must not run when runtime fetch reads process.env proxies')
    })
    try {
      const client = getMainHttpClient()
      const directRes = await client.fetchDirect!(`https://127.0.0.1:${httpsOriginPort}/direct`, {
        headers: { Authorization: 'Bearer direct-tok' }
      })
      expect(await directRes.json()).toEqual({ path: '/direct', auth: 'Bearer direct-tok' })

      const exemptRes = await client.fetchThroughProxy!(
        { httpProxyUrl: `http://127.0.0.1:${claudeProxy.port}`, httpProxyBypassRules: '127.0.0.1' },
        `https://127.0.0.1:${httpsOriginPort}/exempt`,
        { headers: { Authorization: 'Bearer exempt-tok' } },
        { bypassRuleStyle: 'no-proxy' }
      )
      expect(await exemptRes.json()).toEqual({ path: '/exempt', auth: 'Bearer exempt-tok' })

      const redirectedRes = await client.fetchThroughProxy!(
        { httpProxyUrl: `http://127.0.0.1:${claudeProxy.port}`, httpProxyBypassRules: '127.0.0.1' },
        'http://proxied.invalid/start',
        { headers: { Authorization: 'Bearer leaked-if-kept' } },
        { bypassRuleStyle: 'no-proxy' }
      )
      expect(redirectedRes.redirected).toBe(true)
      expect(await redirectedRes.json()).toEqual({ path: '/redirected', auth: undefined })

      expect(fetchSpy).not.toHaveBeenCalled()
      expect(trapProxy.connects).toEqual([])
      expect(trapProxy.httpReqs).toEqual([])

      // Unusable env proxy (e.g. socks5://) fails closed instead of taking the direct node:http(s) hop,
      // while loopback/NO_PROXY-exempt targets and explicit fetchDirect still succeed directly.
      vi.stubEnv('HTTPS_PROXY', 'socks5://127.0.0.1:9')
      await expect(
        client.fetch('https://api.anthropic.invalid/api/oauth/usage', {
          headers: { Authorization: 'Bearer secret-tok' }
        })
      ).rejects.toThrow('Unsupported proxy protocol')
      const loopbackUnderSocks = await client.fetch(`https://127.0.0.1:${httpsOriginPort}/loopback`)
      expect(await loopbackUnderSocks.json()).toEqual({ path: '/loopback', auth: undefined })
      const directUnderSocks = await client.fetchDirect!(
        `https://127.0.0.1:${httpsOriginPort}/direct-socks`
      )
      expect(await directUnderSocks.json()).toEqual({ path: '/direct-socks', auth: undefined })
      // Non-HTTP(S) ALL_PROXY stays direct for non-loopback targets too (matching main and Bun),
      // while scheme-specific HTTPS_PROXY=socks5:// fails closed.
      expect(
        resolveEnvProxyDecisionForUrl('https://api.anthropic.invalid/', {
          ALL_PROXY: 'socks5://127.0.0.1:9'
        })
      ).toEqual({ kind: 'direct' })
      expect(
        resolveEnvProxyDecisionForUrl('http://api.anthropic.invalid/', {
          HTTPS_PROXY: 'http://127.0.0.1:8080',
          ALL_PROXY: 'socks5://127.0.0.1:9'
        })
      ).toEqual({ kind: 'direct' })
      expect(
        resolveEnvProxyDecisionForUrl('https://api.anthropic.invalid/', {
          HTTPS_PROXY: 'socks5://127.0.0.1:9'
        }).kind
      ).toBe('unusable')
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      fetchSpy.mockRestore()
    }
  })
})
