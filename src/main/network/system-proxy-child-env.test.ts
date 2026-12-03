import { afterEach, describe, expect, it, vi } from 'vitest'
import { setNetworkProxySettingsSource } from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import { setDefaultProxySessionResolver, type ProxySession } from './electron-default-proxy-session'
import { applyProxySettingsToSession } from './proxy-settings'
import { resolveConfiguredOrSystemProxyEnv } from './system-proxy-child-env'
import {
  isProxyAuthenticationError,
  parseSystemProxyRule,
  shouldRetrySystemProxyConnectionFailure
} from './system-proxy-pac-rules'

const SETTINGS_PROXY = 'http://proxy.example:3128'
const QUOTA_URL = 'https://daily-cloudcode-pa.googleapis.com/'
const OAUTH_URL = 'https://oauth2.googleapis.com/'
const TARGET_URLS = [QUOTA_URL, OAUTH_URL] as const

function createProxySession(resolveProxy: ProxySession['resolveProxy']): ProxySession {
  return { resolveProxy, setProxy: vi.fn(async () => {}) }
}

describe('parseSystemProxyRule', () => {
  it('preserves ordered Go-supported proxies, IPv6, SOCKS5 default port, and DIRECT fallback', () => {
    expect(parseSystemProxyRule('PROXY primary:8080; PROXY backup:8080; DIRECT')).toEqual({
      proxies: ['http://primary:8080', 'http://backup:8080'],
      hasDirectFallback: true,
      directFirst: false,
      hasUnsupportedProxy: false
    })
    expect(parseSystemProxyRule('PROXY [::1]:7890')).toEqual({
      proxies: ['http://[::1]:7890'],
      hasDirectFallback: false,
      directFirst: false,
      hasUnsupportedProxy: false
    })
    expect(parseSystemProxyRule('SOCKS 127.0.0.1:1080; SOCKS5 127.0.0.1; DIRECT')).toEqual({
      proxies: ['socks5://127.0.0.1:1080'],
      hasDirectFallback: true,
      directFirst: false,
      hasUnsupportedProxy: true
    })
    expect(parseSystemProxyRule('QUIC edge.example:443; HTTPS corp.example:8443')).toEqual({
      proxies: ['https://corp.example:8443'],
      hasDirectFallback: false,
      directFirst: false,
      hasUnsupportedProxy: true
    })
  })

  it('distinguishes DIRECT-first from strict unsupported proxies and rejects credentials/malformed hosts', () => {
    expect(parseSystemProxyRule('DIRECT; PROXY 127.0.0.1:7890')).toEqual({
      proxies: [],
      hasDirectFallback: false,
      directFirst: true,
      hasUnsupportedProxy: false
    })
    expect(parseSystemProxyRule('SOCKS 127.0.0.1:1080')).toEqual({
      proxies: [],
      hasDirectFallback: false,
      directFirst: false,
      hasUnsupportedProxy: true
    })
    for (const bad of [
      'PROXY user:secret@127.0.0.1:7890',
      'PROXY 127.0.0.1:7890/path',
      'PROXY 127.0.0.1:7890?a=1',
      'PROXY 127.0.0.1:0',
      'PROXY 127.0.0.1:99999',
      'PROXY 127.0.0.1:7890 extra'
    ]) {
      expect(parseSystemProxyRule(bad).proxies).toEqual([])
    }
  })

  it('distinguishes proxy connection errors from HTTP 407 proxy auth challenges', () => {
    expect(
      shouldRetrySystemProxyConnectionFailure(
        'proxyconnect tcp: dial tcp 127.0.0.1:7890: connect: connection refused'
      )
    ).toBe(true)
    expect(
      shouldRetrySystemProxyConnectionFailure(
        'socks connect tcp 127.0.0.1:1080->oauth2.googleapis.com:443: connection refused'
      )
    ).toBe(true)
    const authChallenge = 'proxyconnect tcp: HTTP 407 Proxy Authentication Required'
    expect(isProxyAuthenticationError(authChallenge)).toBe(true)
    expect(shouldRetrySystemProxyConnectionFailure(authChallenge)).toBe(false)
  })
})

describe('resolveConfiguredOrSystemProxyEnv', () => {
  afterEach(() => {
    setNetworkProxySettingsSource(null)
    setDefaultProxySessionResolver(null)
  })

  it('requires a Go-usable inherited proxy for HTTPS targets instead of letting HTTP_PROXY/ALL_PROXY/POSIX Https_Proxy suppress resolution', async () => {
    const resolveProxy = vi.fn(async () => 'PROXY 127.0.0.1:7890')
    setDefaultProxySessionResolver(() => createProxySession(resolveProxy))

    for (const env of [
      { PATH: '/usr/bin', HTTP_PROXY: 'http://http-only:8080' },
      { PATH: '/usr/bin', ALL_PROXY: 'socks5://all-only:1080' },
      { PATH: '/usr/bin', Https_Proxy: 'http://mixed-case:8080' }
    ]) {
      const resolved = await resolveConfiguredOrSystemProxyEnv(env, {
        settings: { httpProxyUrl: '' },
        targetUrls: TARGET_URLS,
        platform: 'darwin'
      })
      expect(resolved.source).toBe('system')
      expect(resolved.env?.HTTPS_PROXY).toBe('http://127.0.0.1:7890')
    }

    // Existing HTTP_PROXY is preserved when filling missing HTTPS_PROXY.
    const preserved = await resolveConfiguredOrSystemProxyEnv(
      { PATH: '/usr/bin', HTTP_PROXY: 'http://http-only:8080' },
      { settings: { httpProxyUrl: '' }, targetUrls: TARGET_URLS, platform: 'darwin' }
    )
    expect(preserved.env?.HTTP_PROXY).toBe('http://http-only:8080')
    expect(preserved.env?.HTTPS_PROXY).toBe('http://127.0.0.1:7890')

    // On Windows, mixed-case Https_Proxy IS read by Go and wins as inherited.
    resolveProxy.mockClear()
    const winEnv = { PATH: 'C:\\Windows', Https_Proxy: 'http://win-inherited:8080' }
    const winResolved = await resolveConfiguredOrSystemProxyEnv(winEnv, {
      settings: { httpProxyUrl: SETTINGS_PROXY },
      targetUrls: TARGET_URLS,
      platform: 'win32'
    })
    expect(winResolved).toEqual({ env: winEnv, fallbackEnvs: [], source: 'inherited' })
    expect(resolveProxy).not.toHaveBeenCalled()
  })

  it('evaluates Chromium-syntax Settings bypass rules accurately before setting Go NO_PROXY', async () => {
    // Bare `googleapis.com` matches exact host in Chromium (NOT subdomains); must not widen in Go NO_PROXY.
    const exactRule = await resolveConfiguredOrSystemProxyEnv(
      { PATH: '/usr/bin' },
      {
        settings: {
          httpProxyUrl: SETTINGS_PROXY,
          httpProxyBypassRules: 'googleapis.com;localhost'
        },
        targetUrls: TARGET_URLS,
        platform: 'darwin'
      }
    )
    expect(exactRule.source).toBe('settings')
    expect(exactRule.env?.HTTPS_PROXY).toBe(SETTINGS_PROXY)
    expect(exactRule.env?.NO_PROXY).toBe('localhost')

    // Wildcard `*.googleapis.com` bypasses both targets in Chromium -> no proxy injected.
    const wildcardRule = await resolveConfiguredOrSystemProxyEnv(
      { PATH: '/usr/bin' },
      {
        settings: { httpProxyUrl: SETTINGS_PROXY, httpProxyBypassRules: '*.googleapis.com' },
        targetUrls: TARGET_URLS,
        platform: 'darwin'
      }
    )
    expect(wildcardRule.source).toBe('none')
    expect(wildcardRule.env?.HTTPS_PROXY).toBeUndefined()

    // Exact host bypass for OAuth only keeps quota proxied while adding oauth2.googleapis.com to NO_PROXY.
    const splitRule = await resolveConfiguredOrSystemProxyEnv(
      { PATH: '/usr/bin' },
      {
        settings: { httpProxyUrl: SETTINGS_PROXY, httpProxyBypassRules: 'oauth2.googleapis.com' },
        targetUrls: TARGET_URLS,
        platform: 'darwin'
      }
    )
    expect(splitRule.source).toBe('settings')
    expect(splitRule.env?.HTTPS_PROXY).toBe(SETTINGS_PROXY)
    expect(splitRule.env?.NO_PROXY).toBe('oauth2.googleapis.com')
  })

  it('preserves split PAC routes across quota and OAuth endpoints and ordered backup proxies', async () => {
    const proxySession = createProxySession(async (url) =>
      url === QUOTA_URL ? 'DIRECT' : 'PROXY primary:8080; PROXY backup:8080; DIRECT'
    )
    const resolved = await resolveConfiguredOrSystemProxyEnv(
      { PATH: '/usr/bin', NO_PROXY: 'corp.internal' },
      { settings: {}, targetUrls: TARGET_URLS, proxySession, platform: 'darwin' }
    )

    expect(resolved.source).toBe('system')
    expect(resolved.env?.HTTPS_PROXY).toBe('http://primary:8080')
    expect(resolved.env?.NO_PROXY).toBe(
      'corp.internal,localhost,127.0.0.1,::1,daily-cloudcode-pa.googleapis.com'
    )
    expect(resolved.fallbackEnvs).toHaveLength(2)
    expect(resolved.fallbackEnvs[0].HTTPS_PROXY).toBe('http://backup:8080')
    expect(resolved.fallbackEnvs[1].HTTPS_PROXY).toBeUndefined()
  })

  it('fails closed on strict unsupported OS system proxies instead of going direct', async () => {
    const strictSocks4 = createProxySession(async () => 'SOCKS 127.0.0.1:1080')
    const resolved = await resolveConfiguredOrSystemProxyEnv(
      { PATH: '/usr/bin' },
      { settings: {}, targetUrls: TARGET_URLS, proxySession: strictSocks4, platform: 'darwin' }
    )
    expect(resolved.source).toBe('unsupported-system-proxy')
  })

  it('stays safe in headless hosts, coalesces stalled lookups across cancellations, and waits for session transitions', async () => {
    const callerEnv = { PATH: '/usr/bin' }
    // Headless orcad: no proxy session registered.
    expect(
      await resolveConfiguredOrSystemProxyEnv(callerEnv, { settings: {}, targetUrls: TARGET_URLS })
    ).toEqual({ env: callerEnv, fallbackEnvs: [], source: 'none' })

    // Coalesce repeated cancelled lookups against one stalled session so native calls do not pile up.
    const resolveProxy = vi.fn(() => new Promise<string>(() => {}))
    const stalledSession = createProxySession(resolveProxy)
    await Promise.all(
      Array.from({ length: 10 }, () => {
        const controller = new AbortController()
        const pending = resolveConfiguredOrSystemProxyEnv(callerEnv, {
          settings: {},
          targetUrls: [QUOTA_URL],
          proxySession: stalledSession,
          signal: controller.signal,
          resolveTimeoutMs: 5_000
        })
        controller.abort()
        return pending
      })
    )
    expect(resolveProxy).toHaveBeenCalledTimes(1)

    // Waits for an in-flight setProxy({ mode: 'system' }) transition before resolving.
    let finishSetProxy!: () => void
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    let mode: 'pinned' | 'system' = 'pinned'
    const transitioningSession: ProxySession = {
      setProxy: vi.fn(async (config) => {
        if (config.mode === 'system') {
          await new Promise<void>((resolve) => {
            finishSetProxy = () => {
              mode = 'system'
              resolve()
            }
            markStarted()
          })
        }
      }),
      resolveProxy: vi.fn(async () =>
        mode === 'pinned' ? 'PROXY stale-pin.example:3128' : 'PROXY 127.0.0.1:7890'
      )
    }
    await applyProxySettingsToSession(transitioningSession, {
      httpProxyUrl: 'http://stale-pin.example:3128'
    })
    const clearing = applyProxySettingsToSession(transitioningSession, { httpProxyUrl: '' })
    await started

    const resolvedPromise = resolveConfiguredOrSystemProxyEnv(callerEnv, {
      settings: {},
      targetUrls: [QUOTA_URL],
      proxySession: transitioningSession
    })
    finishSetProxy()
    await clearing

    const resolved = await resolvedPromise
    expect(resolved.source).toBe('system')
    expect(resolved.env?.HTTPS_PROXY).toBe('http://127.0.0.1:7890')
  })
})
