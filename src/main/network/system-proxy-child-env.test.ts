import { getEventListeners } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setNetworkProxySettingsSource } from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import { setDefaultProxySessionResolver, type ProxySession } from './electron-default-proxy-session'
import { applyProxySettingsToSession } from './proxy-settings'
import { resolveConfiguredOrSystemProxyEnv } from './system-proxy-child-env'
import { invalidateSystemProxyLookupCache } from './system-proxy-lookup-cache'
import {
  isProxyAuthenticationError,
  MAX_PARSED_SYSTEM_PROXIES,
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
    expect(
      shouldRetrySystemProxyConnectionFailure(
        'socks connect tcp 127.0.0.1:1080->oauth2.googleapis.com:443: username/password authentication failed'
      )
    ).toBe(false)
    expect(
      shouldRetrySystemProxyConnectionFailure(
        'socks connect tcp 127.0.0.1:1080->oauth2.googleapis.com:443: connection not allowed by ruleset'
      )
    ).toBe(false)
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

    // Scheme-scoped wss:// bypass must not bypass HTTPS targets; POSIX ignores mixed-case No_Proxy.
    const schemeRule = await resolveConfiguredOrSystemProxyEnv(
      { PATH: '/usr/bin', No_Proxy: '*' },
      {
        settings: { httpProxyUrl: SETTINGS_PROXY, httpProxyBypassRules: 'wss://*.googleapis.com' },
        targetUrls: TARGET_URLS,
        platform: 'darwin'
      }
    )
    expect(schemeRule.source).toBe('settings')
    expect(schemeRule.env?.HTTPS_PROXY).toBe(SETTINGS_PROXY)
    expect(schemeRule.env?.NO_PROXY).toBe('')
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

    // Intersecting multiple proxied origins keeps only mutually permitted proxies (capped at 3) + optional DIRECT.
    const sharedSession = createProxySession(async (url) =>
      url === QUOTA_URL
        ? 'PROXY q1:8080; PROXY s1:8080; PROXY s2:8080; DIRECT'
        : 'PROXY s1:8080; PROXY s2:8080; PROXY o1:8080; DIRECT'
    )
    const shared = await resolveConfiguredOrSystemProxyEnv(
      { PATH: '/usr/bin' },
      { settings: {}, targetUrls: TARGET_URLS, proxySession: sharedSession, platform: 'darwin' }
    )
    const sharedProxyUrls = [shared.env, ...shared.fallbackEnvs]
      .map((entry) => entry?.HTTPS_PROXY)
      .filter((proxy): proxy is string => proxy !== undefined)
    expect(sharedProxyUrls).toEqual(['http://s1:8080', 'http://s2:8080'])
    expect(sharedProxyUrls.length).toBeLessThanOrEqual(MAX_PARSED_SYSTEM_PROXIES)
    expect(shared.fallbackEnvs.at(-1)?.HTTPS_PROXY).toBeUndefined()

    // Strictly disjoint per-origin PAC policies without DIRECT fail closed instead of violating OAuth policy.
    const disjointSession = createProxySession(async (url) =>
      url === QUOTA_URL
        ? 'PROXY q1:8080; PROXY q2:8080; PROXY q3:8080'
        : 'PROXY o1:8080; PROXY o2:8080; PROXY o3:8080'
    )
    const disjoint = await resolveConfiguredOrSystemProxyEnv(
      { PATH: '/usr/bin' },
      { settings: {}, targetUrls: TARGET_URLS, proxySession: disjointSession, platform: 'darwin' }
    )
    expect(disjoint.source).toBe('conflicting-system-proxy')

    // Inherited NO_PROXY excludes bypassed origins from PAC intersection so quota can still use its proxy.
    const bypassedResolveProxy = vi.fn(async (url: string) =>
      url === QUOTA_URL ? 'PROXY quota:8080' : 'PROXY oauth:8080'
    )
    const bypassedOauth = await resolveConfiguredOrSystemProxyEnv(
      { PATH: '/usr/bin', NO_PROXY: 'oauth2.googleapis.com' },
      {
        settings: {},
        targetUrls: TARGET_URLS,
        proxySession: createProxySession(bypassedResolveProxy),
        platform: 'darwin'
      }
    )
    expect(bypassedOauth.source).toBe('system')
    expect(bypassedOauth.env?.HTTPS_PROXY).toBe('http://quota:8080')
    expect(bypassedOauth.env?.NO_PROXY).toBe('oauth2.googleapis.com,localhost,127.0.0.1,::1')
    expect(bypassedResolveProxy).toHaveBeenCalledTimes(1)
    expect(bypassedResolveProxy).toHaveBeenCalledWith(QUOTA_URL)

    // Unsupported proxy followed by DIRECT adds that origin to direct bypass instead of sharing another origin's proxy.
    const socksDirectSession = createProxySession(async (url) =>
      url === QUOTA_URL ? 'SOCKS legacy:1080; DIRECT' : 'PROXY corp:8080'
    )
    const socksDirectSplit = await resolveConfiguredOrSystemProxyEnv(
      { PATH: '/usr/bin' },
      {
        settings: {},
        targetUrls: TARGET_URLS,
        proxySession: socksDirectSession,
        platform: 'darwin'
      }
    )
    expect(socksDirectSplit.source).toBe('system')
    expect(socksDirectSplit.env?.HTTPS_PROXY).toBe('http://corp:8080')
    expect(socksDirectSplit.env?.NO_PROXY).toBe(
      'localhost,127.0.0.1,::1,daily-cloudcode-pa.googleapis.com'
    )

    // A failed lookup for one origin prevents attaching a quota-only DIRECT fallback.
    const partialFailSession = createProxySession(async (url) => {
      if (url === OAUTH_URL) {
        throw new Error('OAuth PAC lookup failed')
      }
      return 'PROXY q1:8080; DIRECT'
    })
    const partial = await resolveConfiguredOrSystemProxyEnv(
      { PATH: '/usr/bin' },
      {
        settings: {},
        targetUrls: TARGET_URLS,
        proxySession: partialFailSession,
        platform: 'darwin'
      }
    )
    expect(partial.source).toBe('system')
    expect(partial.env?.HTTPS_PROXY).toBe('http://q1:8080')
    expect(partial.fallbackEnvs).toEqual([])
  })

  it('fails closed on strict unsupported OS system proxies unless inherited NO_PROXY bypasses all targets', async () => {
    const resolveProxy = vi.fn(async () => 'SOCKS 127.0.0.1:1080')
    const strictSocks4 = createProxySession(resolveProxy)
    const resolved = await resolveConfiguredOrSystemProxyEnv(
      { PATH: '/usr/bin' },
      { settings: {}, targetUrls: TARGET_URLS, proxySession: strictSocks4, platform: 'darwin' }
    )
    expect(resolved.source).toBe('unsupported-system-proxy')

    resolveProxy.mockClear()
    const bypassed = await resolveConfiguredOrSystemProxyEnv(
      { PATH: '/usr/bin', NO_PROXY: '*' },
      { settings: {}, targetUrls: TARGET_URLS, proxySession: strictSocks4, platform: 'darwin' }
    )
    expect(bypassed.source).toBe('none')
    expect(resolveProxy).not.toHaveBeenCalled()
  })

  it('stays safe in headless hosts, coalesces stalled lookups across cancellations, and waits for session transitions', async () => {
    const callerEnv = { PATH: '/usr/bin' }
    // Headless orcad: no proxy session registered.
    expect(
      await resolveConfiguredOrSystemProxyEnv(callerEnv, { settings: {}, targetUrls: TARGET_URLS })
    ).toEqual({ env: callerEnv, fallbackEnvs: [], source: 'none' })

    // Coalesce repeated cancelled and timed-out lookups against one stalled session without retaining abort listeners.
    let rejectStalledLookup!: (error: Error) => void
    let callCount = 0
    const resolveProxy = vi.fn(() => {
      callCount += 1
      if (callCount === 1) {
        return new Promise<string>((_resolve, reject) => {
          rejectStalledLookup = reject
        })
      }
      return Promise.resolve('PROXY 127.0.0.1:7890')
    })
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
    const timeoutController = new AbortController()
    const timedOut = await resolveConfiguredOrSystemProxyEnv(callerEnv, {
      settings: {},
      targetUrls: [QUOTA_URL],
      proxySession: stalledSession,
      signal: timeoutController.signal,
      resolveTimeoutMs: 5
    })
    expect(timedOut).toEqual({ env: callerEnv, fallbackEnvs: [], source: 'none' })
    expect(getEventListeners(timeoutController.signal, 'abort')).toHaveLength(0)
    expect(resolveProxy).toHaveBeenCalledTimes(1)

    // Settling the stalled lookup with a rejection must not leak an unhandled rejection and allows fresh lookups.
    rejectStalledLookup(new Error('PAC lookup failed'))
    await Promise.resolve()
    const recovered = await resolveConfiguredOrSystemProxyEnv(callerEnv, {
      settings: {},
      targetUrls: [QUOTA_URL],
      proxySession: stalledSession
    })
    expect(recovered.source).toBe('system')
    expect(recovered.env?.HTTPS_PROXY).toBe('http://127.0.0.1:7890')
    expect(resolveProxy).toHaveBeenCalledTimes(2)

    // Waits for an in-flight setProxy({ mode: 'system' }) transition before resolving, detaching timed-out waiters cleanly.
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

    const readinessTimeoutController = new AbortController()
    const readinessTimedOut = await resolveConfiguredOrSystemProxyEnv(callerEnv, {
      settings: {},
      targetUrls: [QUOTA_URL],
      proxySession: transitioningSession,
      signal: readinessTimeoutController.signal,
      resolveTimeoutMs: 5
    })
    expect(readinessTimedOut).toEqual({ env: callerEnv, fallbackEnvs: [], source: 'none' })
    expect(getEventListeners(readinessTimeoutController.signal, 'abort')).toHaveLength(0)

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

    // A session pinned to an HTTP_PROXY-only env override must not be reported as OS system proxy for HTTPS.
    const envPinnedSession = createProxySession(async () => 'DIRECT')
    await applyProxySettingsToSession(
      envPinnedSession,
      { httpProxyUrl: '' },
      { env: { HTTP_PROXY: 'http://http-only:8080' } }
    )
    const envPinned = await resolveConfiguredOrSystemProxyEnv(
      { PATH: '/usr/bin', HTTP_PROXY: 'http://http-only:8080' },
      { settings: {}, targetUrls: TARGET_URLS, proxySession: envPinnedSession, platform: 'darwin' }
    )
    expect(envPinned.source).toBe('none')

    // A proxy settings transition evicts a previously stalled lookup so the next refresh recovers.
    let stalledCall = 0
    const recoveringSession = createProxySession(() => {
      stalledCall += 1
      return stalledCall === 1
        ? new Promise<string>(() => {})
        : Promise.resolve('PROXY 127.0.0.1:7892')
    })
    const firstTimeout = await resolveConfiguredOrSystemProxyEnv(callerEnv, {
      settings: {},
      targetUrls: [QUOTA_URL],
      proxySession: recoveringSession,
      resolveTimeoutMs: 5
    })
    expect(firstTimeout.source).toBe('none')
    await applyProxySettingsToSession(recoveringSession, { httpProxyUrl: '' }, { env: {} })
    const afterSettingsChange = await resolveConfiguredOrSystemProxyEnv(callerEnv, {
      settings: {},
      targetUrls: [QUOTA_URL],
      proxySession: recoveringSession
    })
    expect(afterSettingsChange.source).toBe('system')
    expect(afterSettingsChange.env?.HTTPS_PROXY).toBe('http://127.0.0.1:7892')
  })

  it('caches settled lookups only when opt-in cacheTtlMs is set and prevents invalidated in-flight lookups from poisoning the cache', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(1_000_000)
      const callerEnv = { PATH: '/usr/bin' }
      let releaseFirst!: (value: string) => void
      let call = 0
      const session = createProxySession(() => {
        call += 1
        if (call === 1) {
          return new Promise<string>((resolve) => {
            releaseFirst = resolve
          })
        }
        if (call === 2) {
          return Promise.resolve('PROXY fresh.example:8080')
        }
        if (call === 3) {
          return Promise.resolve('PROXY uncached-live.example:8080')
        }
        return Promise.resolve('DIRECT')
      })

      const firstPromise = resolveConfiguredOrSystemProxyEnv(callerEnv, {
        settings: {},
        targetUrls: [QUOTA_URL],
        proxySession: session,
        cacheTtlMs: 60_000
      })
      invalidateSystemProxyLookupCache(session)
      releaseFirst('PROXY stale.example:8080')
      const first = await firstPromise
      expect(first.env?.HTTPS_PROXY).toBe('http://stale.example:8080')

      // Invalidated while in flight, so the stale result must not be cached.
      const second = await resolveConfiguredOrSystemProxyEnv(callerEnv, {
        settings: {},
        targetUrls: [QUOTA_URL],
        proxySession: session,
        cacheTtlMs: 60_000
      })
      expect(second.env?.HTTPS_PROXY).toBe('http://fresh.example:8080')

      // Opt-in caller within TTL reuses the cached fresh result instead of reading the live mock.
      const cached = await resolveConfiguredOrSystemProxyEnv(callerEnv, {
        settings: {},
        targetUrls: [QUOTA_URL],
        proxySession: session,
        cacheTtlMs: 60_000
      })
      expect(cached.env?.HTTPS_PROXY).toBe('http://fresh.example:8080')

      // Callers without cacheTtlMs (e.g. relay WebSocket routing, Antigravity) bypass the cache and read live.
      const uncached = await resolveConfiguredOrSystemProxyEnv(callerEnv, {
        settings: {},
        targetUrls: [QUOTA_URL],
        proxySession: session
      })
      expect(uncached.env?.HTTPS_PROXY).toBe('http://uncached-live.example:8080')

      // After TTL expiry, opt-in caller re-resolves from the session.
      await vi.advanceTimersByTimeAsync(60_000)
      const refreshed = await resolveConfiguredOrSystemProxyEnv(callerEnv, {
        settings: {},
        targetUrls: [QUOTA_URL],
        proxySession: session,
        cacheTtlMs: 60_000
      })
      expect(refreshed.source).toBe('none')
    } finally {
      vi.useRealTimers()
    }
  })
})
