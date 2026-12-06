import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setNetworkProxySettingsSource } from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import { setDefaultProxySessionResolver } from './electron-default-proxy-session'
import { resolveWebSocketProxy } from './websocket-proxy-route'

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

describe('resolveWebSocketProxy', () => {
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
    expect((await resolveWebSocketProxy(RELAY_URL))?.href).toBe('http://user:pw@corp.example:3128/')

    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: 'http://corp.example:3128',
      httpProxyBypassRules: 'relay.example'
    }))
    expect(await resolveWebSocketProxy(RELAY_URL)).toBeNull()
  })

  it('falls back to the OS proxy as the session resolves it for the https equivalent', async () => {
    const resolveProxy = vi.fn(async () => 'PROXY os-proxy.example:8080; DIRECT')
    setDefaultProxySessionResolver(() => ({ resolveProxy, setProxy: vi.fn(async () => {}) }))
    expect((await resolveWebSocketProxy(RELAY_URL))?.href).toBe('http://os-proxy.example:8080/')
    expect(resolveProxy).toHaveBeenCalledWith('https://relay.example/v1/host/control')

    resolveProxy.mockResolvedValue('DIRECT')
    expect(await resolveWebSocketProxy(RELAY_URL)).toBeNull()
    // SOCKS is not something the CONNECT tunnel can use: dial as before.
    resolveProxy.mockResolvedValue('SOCKS5 os-proxy.example:1080')
    expect(await resolveWebSocketProxy(RELAY_URL)).toBeNull()
  })

  it('keeps the inherited proxy environment first, and alone on hosts without a session', async () => {
    vi.stubEnv('HTTPS_PROXY', 'http://env-proxy.example:8080')
    setNetworkProxySettingsSource(() => ({ httpProxyUrl: 'http://corp.example:3128' }))
    expect((await resolveWebSocketProxy(RELAY_URL))?.href).toBe('http://env-proxy.example:8080/')

    setNetworkProxySettingsSource(null)
    expect((await resolveWebSocketProxy(RELAY_URL))?.href).toBe('http://env-proxy.example:8080/')
    vi.stubEnv('HTTPS_PROXY', '')
    expect(await resolveWebSocketProxy(RELAY_URL)).toBeNull()
  })
})
