import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setNetworkProxySettingsSource } from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import { createProxyCaTempDir, createProxyCaTestPki } from './__fixtures__/proxy-ca-fixtures'
import { setDefaultProxySessionResolver } from './electron-default-proxy-session'
import { notifyProxySessionReadinessChanged } from './proxy-session-readiness-listeners'
import {
  createCachedWebSocketRouteResolver,
  createRoutedWebSocketAgentSelector,
  lookupWebSocketRoute,
  WEBSOCKET_ROUTE_CACHE_MS
} from './websocket-proxy-route'

const proxyOf = async (target: URL): Promise<string | null> =>
  (await lookupWebSocketRoute(target))?.proxy.href ?? null

const PROXY_ENV_KEYS = [
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy'
]
const RELAY_URL = new URL('wss://relay.example/v1/host/control')

describe('lookupWebSocketRoute', () => {
  beforeEach(() => {
    for (const key of PROXY_ENV_KEYS) {
      vi.stubEnv(key, '')
    }
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    setNetworkProxySettingsSource(null)
    setDefaultProxySessionResolver(null)
  })

  it("uses Orca's proxy setting, honoring its bypass rules", async () => {
    setNetworkProxySettingsSource(() => ({ httpProxyUrl: 'http://user:pw@corp.example:3128' }))
    expect(await proxyOf(RELAY_URL)).toBe('http://user:pw@corp.example:3128/')

    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: 'http://corp.example:3128',
      httpProxyBypassRules: 'relay.example'
    }))
    expect(await proxyOf(RELAY_URL)).toBeNull()
  })

  it("carries the configured proxy CA only on routes through Orca's own proxy setting", async () => {
    const dir = createProxyCaTempDir('orca-ws-proxy-ca-')
    try {
      const caPath = join(dir, 'proxy-ca.pem')
      const proxyCaPem = createProxyCaTestPki().proxyCa.cert
      writeFileSync(caPath, proxyCaPem)
      setNetworkProxySettingsSource(() => ({
        httpProxyUrl: 'http://corp.example:3128',
        httpProxyCaPath: caPath
      }))
      const route = await lookupWebSocketRoute(RELAY_URL)
      expect(route?.ca?.some((pem) => pem.trim() === proxyCaPem.trim())).toBe(true)

      // A bypassed host dials directly and never sees the CA.
      setNetworkProxySettingsSource(() => ({
        httpProxyUrl: 'http://corp.example:3128',
        httpProxyBypassRules: 'relay.example',
        httpProxyCaPath: caPath
      }))
      expect(await lookupWebSocketRoute(RELAY_URL)).toBeNull()

      // The inherited environment proxy wins over the setting and gets no proxy CA.
      vi.stubEnv('HTTPS_PROXY', 'http://env-proxy.example:8080')
      setNetworkProxySettingsSource(() => ({
        httpProxyUrl: 'http://corp.example:3128',
        httpProxyCaPath: caPath
      }))
      expect((await lookupWebSocketRoute(RELAY_URL))?.ca).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('falls back to the OS proxy as the session resolves it for the https equivalent', async () => {
    const resolveProxy = vi.fn(async () => 'PROXY os-proxy.example:8080; DIRECT')
    setDefaultProxySessionResolver(() => ({ resolveProxy, setProxy: vi.fn(async () => {}) }))
    expect(await proxyOf(RELAY_URL)).toBe('http://os-proxy.example:8080/')
    expect(resolveProxy).toHaveBeenCalledWith('https://relay.example/v1/host/control')

    resolveProxy.mockResolvedValue('DIRECT')
    expect(await proxyOf(RELAY_URL)).toBeNull()
    // SOCKS is not something the CONNECT tunnel can use: dial as before.
    resolveProxy.mockResolvedValue('SOCKS5 os-proxy.example:1080')
    expect(await proxyOf(RELAY_URL)).toBeNull()
  })

  it('keeps the inherited proxy environment first, and alone on hosts without a session', async () => {
    vi.stubEnv('HTTPS_PROXY', 'http://env-proxy.example:8080')
    setNetworkProxySettingsSource(() => ({ httpProxyUrl: 'http://corp.example:3128' }))
    expect(await proxyOf(RELAY_URL)).toBe('http://env-proxy.example:8080/')

    setNetworkProxySettingsSource(null)
    expect(await proxyOf(RELAY_URL)).toBe('http://env-proxy.example:8080/')
    vi.stubEnv('HTTPS_PROXY', '')
    expect(await proxyOf(RELAY_URL)).toBeNull()
  })

  it('lets only an OS-sourced proxy fall back to a direct dial', async () => {
    setDefaultProxySessionResolver(() => ({
      resolveProxy: async () => 'PROXY os-proxy.example:8080',
      setProxy: vi.fn(async () => {})
    }))
    expect((await lookupWebSocketRoute(RELAY_URL))?.directFallback).toBe(true)
    setNetworkProxySettingsSource(() => ({ httpProxyUrl: 'http://corp.example:3128' }))
    expect((await lookupWebSocketRoute(RELAY_URL))?.directFallback).toBe(false)
    setNetworkProxySettingsSource(null)
    vi.stubEnv('HTTPS_PROXY', 'http://env-proxy.example:8080')
    expect((await lookupWebSocketRoute(RELAY_URL))?.directFallback).toBe(false)
  })
})

describe('createCachedWebSocketRouteResolver', () => {
  afterEach(() => setNetworkProxySettingsSource(null))

  it('serves one lookup per origin for a while, and looks again on expiry, a settings change or a clear', async () => {
    let clock = 0
    const lookup = vi.fn(async (_target: URL) => null)
    const cached = createCachedWebSocketRouteResolver(lookup, () => clock)
    const other = new URL('wss://other.example/v1/host/data')

    await cached.resolve(RELAY_URL)
    await cached.resolve(new URL('wss://relay.example/v1/host/data'))
    await cached.resolve(other)
    expect(lookup).toHaveBeenCalledTimes(2)

    clock = WEBSOCKET_ROUTE_CACHE_MS
    await cached.resolve(RELAY_URL)
    expect(lookup).toHaveBeenCalledTimes(3)

    setNetworkProxySettingsSource(() => ({ httpProxyUrl: 'http://corp.example:3128' }))
    await cached.resolve(RELAY_URL)
    expect(lookup).toHaveBeenCalledTimes(4)

    cached.clear()
    await cached.resolve(RELAY_URL)
    expect(lookup).toHaveBeenCalledTimes(5)
  })

  it('never serves a failed lookup again', async () => {
    const lookup = vi
      .fn<(target: URL) => Promise<null>>()
      .mockRejectedValueOnce(new Error('lookup_failed'))
      .mockResolvedValue(null)
    const cached = createCachedWebSocketRouteResolver(lookup, () => 0)
    await expect(cached.resolve(RELAY_URL)).rejects.toThrow('lookup_failed')
    await expect(cached.resolve(RELAY_URL)).resolves.toBeNull()
    expect(lookup).toHaveBeenCalledTimes(2)
  })
})

describe('createRoutedWebSocketAgentSelector', () => {
  it('picks secure vs plain RoutedWebSocketAgent by URL protocol and resets failed proxies on readiness change', () => {
    const selectAgent = createRoutedWebSocketAgentSelector(async () => null)
    const secure = selectAgent('wss://open.larksuite.com/ws')
    const plain = selectAgent('ws://127.0.0.1:8080/ws')
    expect(secure.protocol).toBe('https:')
    expect(selectAgent('WSS://wake.test/socket')).toBe(secure)
    expect(plain.protocol).toBe('http:')

    const forgetSecure = vi.spyOn(secure, 'forgetFailedProxies')
    const forgetPlain = vi.spyOn(plain, 'forgetFailedProxies')
    notifyProxySessionReadinessChanged({
      resolveProxy: async () => 'DIRECT',
      setProxy: async () => {}
    })
    expect(forgetSecure).toHaveBeenCalledTimes(1)
    expect(forgetPlain).toHaveBeenCalledTimes(1)
  })
})
