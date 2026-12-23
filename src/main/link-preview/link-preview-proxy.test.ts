import { mkdtemp, rm } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import * as workers from '../worker-threads/worker-thread-entry-path'
import type { Session } from 'electron'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { setNetworkProxySettingsSource } from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import type { ProxySession } from '../network/electron-default-proxy-session'
import { setMainHttpClient } from '../network/http-client'
import { applyProxySettingsToSession } from '../network/proxy-settings'
import { getLinkPreview } from './link-preview'
import { linkPreviewTarget } from './link-preview-address-guard'
import { fetchLinkPreviewResource } from './link-preview-page-fetch'
import { linkPreviewRoute, routeForProxyRule } from './link-preview-route'

function fakeSession(stub: ProxySession): Session {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: linkPreviewRoute and applyProxySettingsToSession only invoke the ProxySession subset of Electron.Session.
  return stub as unknown as Session
}

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK4cAAAAASUVORK5CYII=',
  'base64'
)

const SAVED_ENV_KEYS = [
  'HTTP_PROXY',
  'http_proxy',
  'HTTPS_PROXY',
  'https_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy'
] as const

const savedEnv = Object.fromEntries(SAVED_ENV_KEYS.map((key) => [key, process.env[key]]))

function clearProxyEnv(): void {
  for (const key of SAVED_ENV_KEYS) {
    delete process.env[key]
  }
}

async function startHttpProxy(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<{ port: number; close: () => Promise<void> }> {
  const server = http.createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    port,
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}

describe('link preview proxy routing and SSRF boundaries', () => {
  beforeAll(async () => {
    if ('Bun' in globalThis) {
      return
    }
    // Node needs the worker's built entry when running tests from source.
    const dir = await mkdtemp(join(tmpdir(), 'orca-preview-'))
    const entry = join(__dirname, '../network/page-metadata/page-metadata-worker-entry.ts')
    await build({ entryPoints: [entry], outdir: dir, bundle: true, platform: 'node' })
    const layout = workers.currentWorkerEntryLayout(dir)
    const worker = vi.spyOn(workers, 'currentWorkerEntryLayout').mockReturnValue(layout)
    return async () => {
      worker.mockRestore()
      await rm(dir, { recursive: true, force: true })
    }
  })

  afterEach(() => {
    setMainHttpClient(null)
    setNetworkProxySettingsSource(null)
    for (const key of SAVED_ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = savedEnv[key]
      }
    }
  })

  it('routes page, image, and favicon through HTTP_PROXY without cookies and cuts off at </head>', async () => {
    clearProxyEnv()
    const hits: { url: string | undefined; cookie: string | undefined }[] = []
    const proxy = await startHttpProxy((req, res) => {
      hits.push({ url: req.url, cookie: req.headers.cookie })
      if (req.url === 'http://preview.example/post') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.write(
          '<html><head><title>Via Proxy</title>' +
            '<meta property="og:image" content="http://preview.example/card.png">' +
            '<link rel="icon" href="/icon.png"></head><body>'
        )
        return
      }
      if (
        req.url === 'http://preview.example/card.png' ||
        req.url === 'http://preview.example/icon.png'
      ) {
        res.writeHead(200, { 'content-type': 'image/png' })
        res.end(TINY_PNG)
        return
      }
      res.writeHead(404).end()
    })
    try {
      process.env.HTTP_PROXY = `http://127.0.0.1:${proxy.port}`
      const result = await getLinkPreview({ url: 'http://preview.example/post' })
      expect(result.kind).toBe('page')
      if (result.kind === 'page') {
        expect(result.preview.title).toBe('Via Proxy')
        expect(result.preview.imageDataUrl).toMatch(/^data:image\/png;base64,/)
        expect(result.preview.faviconDataUrl).toMatch(/^data:image\/png;base64,/)
      }
      expect(hits.map((h) => h.url).sort()).toEqual([
        'http://preview.example/card.png',
        'http://preview.example/icon.png',
        'http://preview.example/post'
      ])
      expect(hits.every((h) => h.cookie === undefined)).toBe(true)
    } finally {
      await proxy.close()
    }
  })

  it('re-checks every redirect hop and guards a proxied redirect into a NO_PROXY host', async () => {
    clearProxyEnv()
    const hits: (string | undefined)[] = []
    const proxy = await startHttpProxy((req, res) => {
      hits.push(req.url)
      if (req.url === 'http://redirect.example/to-ip') {
        res.writeHead(302, { location: 'http://127.0.0.1/admin' }).end()
        return
      }
      if (req.url === 'http://redirect.example/to-bypassed') {
        res.writeHead(302, { location: 'http://rebind.bypassed.example/secret' }).end()
        return
      }
      res.writeHead(404).end()
    })
    try {
      process.env.HTTP_PROXY = `http://127.0.0.1:${proxy.port}`
      process.env.NO_PROXY = 'bypassed.example'

      const blockedIp = await fetchLinkPreviewResource('http://redirect.example/to-ip', {
        kind: 'page',
        mimeTypes: new Set(['text/html']),
        maxBytes: 4096,
        signal: AbortSignal.timeout(3000)
      })
      expect(blockedIp).toBeNull()
      expect(hits).toEqual(['http://redirect.example/to-ip'])

      // Redirecting from a proxied hop to a NO_PROXY host must switch to the guarded direct path.
      let directLookupHost: string | null = null
      const blockedBypass = await fetchLinkPreviewResource('http://redirect.example/to-bypassed', {
        kind: 'page',
        mimeTypes: new Set(['text/html']),
        maxBytes: 4096,
        signal: AbortSignal.timeout(3000),
        lookup: (hostname, _options, callback) => {
          directLookupHost = hostname
          callback(
            Object.assign(new Error('refused internal'), {
              code: 'ERR_LINK_PREVIEW_BLOCKED_ADDRESS'
            }),
            ''
          )
        }
      })
      expect(blockedBypass).toBeNull()
      expect(directLookupHost).toBe('rebind.bypassed.example')
      expect(hits).toEqual(['http://redirect.example/to-ip', 'http://redirect.example/to-bypassed'])
    } finally {
      await proxy.close()
    }
  })

  it('rejects multi-dot loopback hostnames before routing without quadratic backtracking', () => {
    expect(linkPreviewTarget('http://localhost../')).toBeNull()
    expect(linkPreviewTarget('http://dev.local../')).toBeNull()
    expect(linkPreviewTarget(`http://a${'.'.repeat(64_000)}b/`)).not.toBeNull()
  })

  it('enforces configured settings proxy with Chromium bypass semantics on headless/backend hosts', async () => {
    clearProxyEnv()
    const hits: { url: string | undefined; proxyAuth: string | undefined }[] = []
    const proxy = await startHttpProxy((req, res) => {
      hits.push({ url: req.url, proxyAuth: req.headers['proxy-authorization'] })
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end('<html><head><title>Settings Proxy</title></head><body>ok</body></html>')
    })
    try {
      setNetworkProxySettingsSource(() => ({ httpProxyUrl: 'socks5://127.0.0.1:1080' }))
      expect(await getLinkPreview({ url: 'http://sub.bypassed.example/page' })).toEqual({
        kind: 'unavailable'
      })

      setNetworkProxySettingsSource(() => ({
        httpProxyUrl: `http://alice:secret@127.0.0.1:${proxy.port}`,
        httpProxyBypassRules: 'bypassed.example; http://plain-only.example'
      }))

      // Exact host rule `bypassed.example` must not widen to `sub.bypassed.example`, and cache clears on proxy change.
      const result = await getLinkPreview({ url: 'http://sub.bypassed.example/page' })
      expect(result.kind).toBe('page')
      if (result.kind === 'page') {
        expect(result.preview.title).toBe('Settings Proxy')
      }
      expect(hits[0]).toEqual({
        url: 'http://sub.bypassed.example/page',
        proxyAuth: `Basic ${Buffer.from('alice:secret').toString('base64')}`
      })

      // Chromium scheme rule `http://plain-only.example` matches any port on http, not https.
      await expect(
        linkPreviewRoute(new URL('http://bypassed.example/page'), new AbortController().signal)
      ).resolves.toEqual({ kind: 'direct' })
      await expect(
        linkPreviewRoute(
          new URL('http://plain-only.example:8080/page'),
          new AbortController().signal
        )
      ).resolves.toEqual({ kind: 'direct' })
      await expect(
        linkPreviewRoute(
          new URL('https://plain-only.example:8080/page'),
          new AbortController().signal
        )
      ).resolves.toEqual({
        kind: 'proxy',
        proxies: [`http://alice:secret@127.0.0.1:${proxy.port}`]
      })
    } finally {
      await proxy.close()
    }
  })

  it('fails closed on unsupported headless proxies while honoring explicit NO_PROXY bypasses', async () => {
    clearProxyEnv()
    process.env.ALL_PROXY = 'socks5://127.0.0.1:1080'
    process.env.NO_PROXY = 'direct.example'

    let directLookupCount = 0
    const blocked = await fetchLinkPreviewResource('http://proxied.example/post', {
      kind: 'page',
      mimeTypes: new Set(['text/html']),
      maxBytes: 4096,
      signal: AbortSignal.timeout(3000),
      lookup: (_h, _o, cb) => {
        directLookupCount += 1
        cb(new Error('must not connect directly'), '')
      }
    })
    expect(blocked).toBeNull()
    expect(directLookupCount).toBe(0)

    await expect(
      linkPreviewRoute(new URL('http://direct.example/post'), new AbortController().signal)
    ).resolves.toEqual({ kind: 'direct' })
  })

  it('keeps PAC PROXY; DIRECT fallback guarded and fails closed on mid-lookup policy transitions', async () => {
    expect(routeForProxyRule('DIRECT')).toEqual({ kind: 'direct' })
    expect(routeForProxyRule('DIRECT; PROXY corp.example:8080')).toEqual({ kind: 'direct' })
    expect(routeForProxyRule('PROXY corp.example:8080')).toEqual({ kind: 'proxy' })
    expect(routeForProxyRule('SOCKS5 corp.example:1080')).toEqual({ kind: 'proxy' })
    expect(routeForProxyRule('QUIC corp.example:443')).toEqual({ kind: 'proxy' })
    expect(routeForProxyRule('PROXY corp.example:8080', { pinSystemProxies: true })).toEqual({
      kind: 'proxy',
      proxies: ['http://corp.example:8080']
    })
    expect(routeForProxyRule('SOCKS4 corp.example:1080', { pinSystemProxies: true })).toEqual({
      kind: 'none'
    })
    expect(routeForProxyRule('PROXY corp.example:8080; DIRECT')).toEqual({
      kind: 'proxy',
      proxies: ['http://corp.example:8080'],
      directFallback: true
    })
    expect(routeForProxyRule('SOCKS4 corp.example:1080; DIRECT')).toEqual({ kind: 'none' })
    expect(routeForProxyRule('')).toEqual({ kind: 'none' })
    expect(routeForProxyRule('PROXY proxy.corp:0; DIRECT')).toEqual({ kind: 'none' })

    // When a PAC `PROXY; DIRECT` proxy is unreachable, fallback must run through `guardedLookup` instead of Chromium's unguarded DIRECT.
    const pacSession = fakeSession({
      resolveProxy: async () => 'PROXY corp.example:8080; DIRECT',
      setProxy: async () => {},
      closeAllConnections: async () => {}
    })
    const triedProxies: string[] = []
    setMainHttpClient({
      fetch: async () => {
        throw new Error('mainSessionFetch must not be called for PROXY; DIRECT')
      },
      fetchThroughProxy: async (proxy) => {
        triedProxies.push(proxy.httpProxyUrl ?? '')
        throw new Error('ERR_PROXY_CONNECTION_FAILED')
      },
      proxySession: () => pacSession
    })
    let fallbackLookupHost: string | null = null
    const pacResult = await fetchLinkPreviewResource('http://attacker.example/local', {
      kind: 'page',
      mimeTypes: new Set(['text/html']),
      maxBytes: 4096,
      signal: AbortSignal.timeout(3000),
      lookup: (hostname, _options, callback) => {
        fallbackLookupHost = hostname
        callback(
          Object.assign(new Error('refused internal'), {
            code: 'ERR_LINK_PREVIEW_BLOCKED_ADDRESS'
          }),
          ''
        )
      }
    })
    expect(pacResult).toBeNull()
    expect(triedProxies).toEqual(['http://corp.example:8080'])
    expect(fallbackLookupHost).toBe('attacker.example')

    // A policy transition starting while resolveProxy is pending must fail closed.
    let resolveSetProxy!: () => void
    let resolveLookup!: (value: string) => void
    let setProxyCalls = 0
    const transitioningSession = fakeSession({
      resolveProxy: () =>
        new Promise<string>((resolve) => {
          resolveLookup = resolve
        }),
      setProxy: () => {
        setProxyCalls += 1
        if (setProxyCalls === 1) {
          return Promise.resolve()
        }
        return new Promise<void>((resolve) => {
          resolveSetProxy = resolve
        })
      },
      closeAllConnections: async () => {}
    })

    setMainHttpClient({
      fetch: async () => new Response(''),
      proxySession: () => transitioningSession
    })

    await applyProxySettingsToSession(transitioningSession, {
      httpProxyUrl: 'http://proxy-1.example:8080'
    })
    const routePromise = linkPreviewRoute(
      new URL('https://example.com/post'),
      new AbortController().signal
    )
    const transition = applyProxySettingsToSession(transitioningSession, {
      httpProxyUrl: 'http://proxy-2.example:8080'
    })
    resolveLookup('DIRECT')
    await expect(routePromise).resolves.toEqual({ kind: 'none' })
    resolveSetProxy()
    await transition

    // A request admitted under PROXY must abort synchronously if the session switches to DIRECT before dispatch completes.
    let resolveToDirect!: () => void
    let capturedSignal: AbortSignal | null | undefined
    const dispatchSession = fakeSession({
      resolveProxy: async () => 'PROXY corp.example:8080',
      setProxy: (config) => {
        if (config.mode === 'system') {
          return new Promise<void>((resolve) => {
            resolveToDirect = resolve
          })
        }
        return Promise.resolve()
      },
      closeAllConnections: async () => {}
    })
    await applyProxySettingsToSession(dispatchSession, {
      httpProxyUrl: 'http://corp.example:8080'
    })
    let notifyDispatchStarted!: () => void
    const dispatchStarted = new Promise<void>((resolve) => {
      notifyDispatchStarted = resolve
    })
    setMainHttpClient({
      fetch: (_url, init) => {
        capturedSignal = init?.signal
        notifyDispatchStarted()
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true
          })
        })
      },
      proxySession: () => dispatchSession
    })
    const inFlightPreview = fetchLinkPreviewResource('https://example.com/post', {
      kind: 'page',
      mimeTypes: new Set(['text/html']),
      maxBytes: 4096,
      signal: AbortSignal.timeout(3000)
    })
    await dispatchStarted
    expect(capturedSignal?.aborted).toBe(false)
    const switchToDirect = applyProxySettingsToSession(dispatchSession, { httpProxyUrl: '' })
    expect(capturedSignal?.aborted).toBe(true)
    await expect(inFlightPreview).resolves.toBeNull()
    resolveToDirect()
    await switchToDirect
  })
})
