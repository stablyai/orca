import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setNetworkProxySettingsSource } from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import { setDefaultProxySessionResolver } from './electron-default-proxy-session'
import { notifyProxySessionReadinessChanged } from './proxy-session-readiness-listeners'
import {
  createCachedWebSocketRouteResolver,
  createRoutedWebSocketAgentSelector,
  lookupPairedRuntimeRoute,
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

  it('keeps a paired host bypass local to its port, even with an inherited proxy', async () => {
    vi.stubEnv('HTTP_PROXY', 'http://env.example:8080')
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: 'http://127.0.0.1:7890',
      httpProxyBypassRules: '192.168.1.42:6768'
    }))
    expect(await lookupPairedRuntimeRoute(new URL('ws://192.168.1.42:6768'))).toBeNull()
    expect((await lookupPairedRuntimeRoute(new URL('ws://192.168.1.42:6769')))?.proxy.href).toBe(
      'http://127.0.0.1:7890/'
    )
    setNetworkProxySettingsSource(null)
    vi.stubEnv('NO_PROXY', '192.168.1.0/24')
    expect(await lookupPairedRuntimeRoute(new URL('ws://192.168.1.42:6769'))).toBeNull()
  })

  it('only bypasses the configured WebSocket scheme at a shared port', async () => {
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: 'http://app.example:3128',
      httpProxyBypassRules: 'wss://192.168.1.42:6768'
    }))
    expect(await lookupPairedRuntimeRoute(new URL('wss://192.168.1.42:6768'))).toBeNull()
    expect((await lookupPairedRuntimeRoute(new URL('ws://192.168.1.42:6768')))?.proxy.href).toBe(
      'http://app.example:3128/'
    )
  })

  it('keeps paired routes strict across scheme, ALL_PROXY and system changes', async () => {
    const plain = new URL('ws://paired.example:6768')
    const secure = new URL('wss://paired.example:6768')
    setDefaultProxySessionResolver(() => ({
      resolveProxy: async () => 'PROXY os.example:8080; DIRECT',
      setProxy: async () => {}
    }))
    vi.stubEnv('HTTP_PROXY', 'http://plain.example:3128')
    vi.stubEnv('HTTPS_PROXY', 'http://secure.example:3129')
    vi.stubEnv('ALL_PROXY', 'http://all.example:3130')
    expect(await lookupPairedRuntimeRoute(plain)).toEqual({
      proxy: new URL('http://plain.example:3128'),
      directFallback: false
    })
    expect(await lookupPairedRuntimeRoute(secure)).toEqual({
      proxy: new URL('http://secure.example:3129'),
      directFallback: false
    })
    vi.stubEnv('HTTPS_PROXY', '')
    expect(await lookupPairedRuntimeRoute(secure)).toEqual({
      proxy: new URL('http://all.example:3130'),
      directFallback: false
    })
    vi.stubEnv('NO_PROXY', 'paired.example:6768')
    expect(await lookupPairedRuntimeRoute(plain)).toBeNull()
    vi.stubEnv('ALL_PROXY', '')
    expect(await lookupPairedRuntimeRoute(secure)).toBeNull()
    vi.stubEnv('NO_PROXY', '')
    expect(await lookupPairedRuntimeRoute(secure)).toEqual({
      proxy: new URL('http://os.example:8080'),
      directFallback: false
    })
    setDefaultProxySessionResolver(null)
    expect(await lookupPairedRuntimeRoute(secure)).toBeNull()
  })

  it('never proxies a paired SSH forward, even with a loopback override', async () => {
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: 'http://app.example:3128',
      httpProxyBypassRules: '<-loopback>'
    }))
    for (const host of [
      '127.0.0.1',
      'localhost',
      'localhost.',
      'app.localhost.',
      '[::1]',
      '[::ffff:127.0.0.1]'
    ]) {
      expect(await lookupPairedRuntimeRoute(new URL(`ws://${host}:6768`))).toBeNull()
    }
  })

  it('rejects unsupported explicit proxies without leaking credentials or dialing directly', async () => {
    setNetworkProxySettingsSource(() => ({ httpProxyUrl: 'socks4://user:pass@127.0.0.1:1080' }))
    await expect(lookupPairedRuntimeRoute(new URL('ws://10.0.0.4:6768'))).rejects.toThrow(
      /^Paired runtime connections require an HTTP, HTTPS or SOCKS5 proxy$/
    )
  })

  it('honors SOCKS5 for paired routes without changing generic proxy selection', async () => {
    const target = new URL('wss://paired.example:6768')
    const resolveSystem = vi.fn(async () => 'SOCKS5 os.example:1080; DIRECT')
    setNetworkProxySettingsSource(() => ({ httpProxyUrl: 'socks5://app.example:1080' }))
    expect(await lookupPairedRuntimeRoute(target, resolveSystem)).toEqual({
      proxy: new URL('socks5h://app.example:1080'),
      directFallback: false
    })

    setNetworkProxySettingsSource(null)
    vi.stubEnv('ALL_PROXY', 'socks5://env.example:1080')
    expect(await lookupPairedRuntimeRoute(target, resolveSystem)).toEqual({
      proxy: new URL('socks5://env.example:1080'),
      directFallback: false
    })
    vi.stubEnv('HTTPS_PROXY', 'socks5h://secure.example:1081')
    expect(await lookupPairedRuntimeRoute(target, resolveSystem)).toEqual({
      proxy: new URL('socks5h://secure.example:1081'),
      directFallback: false
    })
    vi.stubEnv('HTTPS_PROXY', '')
    vi.stubEnv('ALL_PROXY', '')
    expect(await lookupPairedRuntimeRoute(target, resolveSystem)).toEqual({
      proxy: new URL('socks5h://os.example:1080'),
      directFallback: false
    })
  })

  it('applies a deliberate direct preference only to its saved server on fresh dials', async () => {
    const target = new URL('wss://paired.example:6768')
    let directIds = ['server-a']
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: 'http://app.example:3128',
      pairedRuntimeDirectServerIds: directIds
    }))
    expect(await lookupPairedRuntimeRoute(target, undefined, 'server-a')).toBeNull()
    expect(await lookupPairedRuntimeRoute(target, undefined, 'server-b')).toEqual({
      proxy: new URL('http://app.example:3128'),
      directFallback: false
    })
    expect(await lookupPairedRuntimeRoute(target)).toEqual({
      proxy: new URL('http://app.example:3128'),
      directFallback: false
    })
    directIds = []
    expect(await lookupPairedRuntimeRoute(target, undefined, 'server-a')).toEqual({
      proxy: new URL('http://app.example:3128'),
      directFallback: false
    })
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
