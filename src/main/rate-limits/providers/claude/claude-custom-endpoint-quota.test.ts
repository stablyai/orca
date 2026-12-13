import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rateLimitShowsRoom } from '../../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../../claude/structured/lifecycle/claude-structured-acquisition-message'
import { PROXY_ENVIRONMENT_KEYS } from '../../../../shared/network/network-proxy'
import { setMainHttpClient } from '../../../network/http-client'
import { RateLimitService } from '../../service/rate-limit-service'
import { hasKnownProvenanceChange } from '../../service/service-result-policy'
import { fetchActiveClaudeRateLimits } from './claude-active-usage-fetch'
import {
  buildCustomEndpointQuotaUrl,
  parseCustomEndpointKeyQuota,
  parseCustomEndpointSeatQuota
} from './claude-custom-endpoint-quota-parser'
import { CLAUDE_NON_SUBSCRIPTION_USAGE_MESSAGE } from './claude-usage-result'

const oauth = vi.hoisted(() => {
  const state: { token: string | null } = { token: null }
  return state
})

vi.mock('./claude-oauth-credentials', () => ({
  readClaudeOAuthCredentials: async () =>
    oauth.token
      ? {
          token: oauth.token,
          source: 'credentials-file',
          unavailable: false,
          hasRefreshableCredentials: true,
          hasSubscriptionRecord: true
        }
      : {
          token: null,
          source: 'none',
          unavailable: false,
          hasRefreshableCredentials: false,
          hasSubscriptionRecord: false
        },
  resolveClaudeOAuthCredentialReadOptions: () => undefined
}))

const host = vi.hoisted(() => {
  const state: {
    managedFile: string
    shellEnv: Record<string, string>
    routerConfigDir: string | undefined
  } = { managedFile: '', shellEnv: {}, routerConfigDir: undefined }
  return state
})

vi.mock('../../../claude-accounts/profiles/routing/claude-profile-installed-router', () => ({
  getClaudeProfileRouter: () => ({ userConfigDir: () => host.routerConfigDir })
}))
vi.mock('../../../claude/configuration/claude-managed-settings-file', () => ({
  claudeManagedSettingsFile: () => host.managedFile
}))
vi.mock('../../../runtime/agent-session/environment/structured-agent-shell-environment', () => ({
  hostShellEnvironment: async () => host.shellEnv
}))

let homeDir: string
let configDir: string

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value))
}

beforeEach(() => {
  oauth.token = null
  homeDir = mkdtempSync(join(tmpdir(), 'orca-claude-custom-quota-'))
  configDir = join(homeDir, '.claude')
  mkdirSync(configDir)
  host.managedFile = join(homeDir, 'managed-settings.json')
  host.shellEnv = {}
  host.routerConfigDir = undefined
  vi.stubEnv('HOME', homeDir)
  vi.stubEnv('USERPROFILE', homeDir)
  vi.stubEnv('CLAUDE_CONFIG_DIR', '')
  for (const key of [
    ...PROXY_ENVIRONMENT_KEYS,
    ...CLAUDE_NON_SUBSCRIPTION_ENV,
    'ANTHROPIC_CUSTOM_HEADERS',
    'CLAUDE_CODE_USE_FOUNDRY'
  ]) {
    vi.stubEnv(key, '')
  }
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  setMainHttpClient(null)
  rmSync(homeDir, { recursive: true, force: true })
})

describe('custom endpoint URL and quota parsers', () => {
  it('enforces HTTPS outside loopback, preserves relay mount prefixes, and rejects official Anthropic hosts', () => {
    expect(
      buildCustomEndpointQuotaUrl(
        'https://user:pass@relay.example:8443/v1?foo=1#bar',
        '/quota-api/seats'
      )
    ).toBe('https://relay.example:8443/quota-api/seats')
    // Shared-host mount prefixes stay scoped instead of climbing to host root.
    expect(
      buildCustomEndpointQuotaUrl('https://shared.example/tenant-a/v1', '/quota-api/seats')
    ).toBe('https://shared.example/tenant-a/quota-api/seats')
    expect(buildCustomEndpointQuotaUrl('https://shared.example/tenant-a/', '/v1/me/quota')).toBe(
      'https://shared.example/tenant-a/v1/me/quota'
    )
    // HTTP is permitted only on loopback.
    expect(buildCustomEndpointQuotaUrl('http://127.0.0.1:8787/v1', '/v1/me/quota')).toBe(
      'http://127.0.0.1:8787/v1/me/quota'
    )
    expect(buildCustomEndpointQuotaUrl('http://localhost:3000', '/quota-api/seats')).toBe(
      'http://localhost:3000/quota-api/seats'
    )
    expect(buildCustomEndpointQuotaUrl('http://[::1]:3000/v1', '/quota-api/seats')).toBe(
      'http://[::1]:3000/quota-api/seats'
    )
    expect(buildCustomEndpointQuotaUrl('http://relay.example/v1', '/quota-api/seats')).toBeNull()
    expect(buildCustomEndpointQuotaUrl('http://192.168.1.50:8080', '/quota-api/seats')).toBeNull()
    expect(
      buildCustomEndpointQuotaUrl('https://api.anthropic.com/v1', '/quota-api/seats')
    ).toBeNull()
    expect(buildCustomEndpointQuotaUrl('https://ANTHROPIC.COM.', '/quota-api/seats')).toBeNull()
    expect(buildCustomEndpointQuotaUrl('file:///etc/passwd', '/quota-api/seats')).toBeNull()
  })

  it('parses /quota-api/seats across all seats in the bounded response and picks the healthiest primary seat', () => {
    const now = Date.parse('2026-12-12T16:00:00Z')
    const exhaustedSeats = Array.from({ length: 9 }, (_, index) => ({
      no: index + 1,
      tier: 'Max 5x',
      state: { code: 'ok' },
      w5h: { used: 1, reset_at: '2026-12-12T19:40:00Z' },
      w7d: { used: 0.9, reset_at: '2026-12-19T07:00:00Z' }
    }))
    const parsed = parseCustomEndpointSeatQuota(
      {
        object: 'key_seats',
        seats: [
          ...exhaustedSeats,
          {
            // Seat #10 (beyond 8) must still be considered.
            no: 10,
            tier: 'Max 5x',
            state: { code: 'ok' },
            w5h: { used: 0.02, reset_at: '2026-12-12T19:40:00Z' },
            w7d: { used: 0, reset_at: '2026-12-19T07:00:00Z' },
            fable7d: { used: 0.125, reset_at: null }
          },
          {
            // Out-of-range primary ratios are dropped; fable-only seat must not beat a primary seat.
            no: 11,
            tier: 'Max 20x',
            state: { code: 'ok' },
            w5h: { used: 1.5, reset_at: '2026-12-12T19:40:00Z' },
            w7d: { used: -0.1, reset_at: '2026-12-19T07:00:00Z' },
            fable7d: { used: 0, reset_at: null }
          }
        ]
      },
      now
    )

    expect(parsed).toMatchObject({
      provider: 'claude',
      status: 'ok',
      error: null,
      planType: 'Max 5x',
      updatedAt: now,
      session: {
        usedPercent: 2,
        windowMinutes: 300,
        resetsAt: Date.parse('2026-12-12T19:40:00Z')
      },
      weekly: {
        usedPercent: 0,
        windowMinutes: 10080,
        resetsAt: Date.parse('2026-12-19T07:00:00Z')
      },
      fableWeekly: {
        usedPercent: 12.5,
        windowMinutes: 10080,
        resetsAt: null
      }
    })
  })

  it('parses /v1/me/quota without marking hard window caps as overage extraUsage and keeps sub-cent precision', () => {
    const now = Date.parse('2026-12-12T16:00:00Z')
    const windowed = parseCustomEndpointKeyQuota(
      {
        object: 'api_key_quota',
        key: { status: 'active', expired: false },
        windows: {
          '5h': { limit: 0.01, used: 0.006, reset_at: '2026-12-12T20:00:00Z' },
          '7d': { limit: 100, used: 25, reset_at: '2026-12-19T00:00:00Z' }
        },
        usd: { limit: 500, used: 120.25, remaining: 379.75 }
      },
      now
    )
    expect(windowed).toMatchObject({
      status: 'ok',
      session: {
        usedPercent: 60,
        windowMinutes: 300,
        resetsAt: Date.parse('2026-12-12T20:00:00Z')
      },
      weekly: {
        usedPercent: 25,
        windowMinutes: 10080,
        resetsAt: Date.parse('2026-12-19T00:00:00Z')
      }
    })
    // Hard window caps must not emit enabled extraUsage that implies overage carries turns.
    expect(windowed?.extraUsage).toBeUndefined()

    // Unspent quota just below the cap must stay below 100% so rateLimitShowsRoom sees headroom.
    const nearCap = parseCustomEndpointKeyQuota(
      {
        object: 'api_key_quota',
        key: { status: 'active', expired: false },
        windows: { '5h': { limit: 100, used: 99.996, reset_at: '2026-12-12T20:00:00Z' } },
        usd: { limit: null }
      },
      now
    )
    expect(nearCap?.session?.usedPercent).toBe(99.99)
    expect(nearCap ? rateLimitShowsRoom(nearCap) : false).toBe(true)

    // Exhausted hard total USD cap must block turns even when 5h/7d windows still show headroom.
    const exhaustedTotal = parseCustomEndpointKeyQuota(
      {
        object: 'api_key_quota',
        key: { status: 'active', expired: false },
        windows: { '5h': { limit: 100, used: 10, reset_at: '2026-12-12T20:00:00Z' } },
        usd: { limit: 50, used: 50, remaining: 0 }
      },
      now
    )
    expect(exhaustedTotal).toMatchObject({
      status: 'ok',
      session: null,
      weekly: null,
      prepaidBalance: { available: false, entries: [{ currencyCode: 'USD', total: 0 }] }
    })
    expect(exhaustedTotal ? rateLimitShowsRoom(exhaustedTotal) : true).toBe(false)

    const subCentBalance = parseCustomEndpointKeyQuota(
      {
        object: 'api_key_quota',
        key: { status: 'active', expired: false },
        windows: { '5h': { limit: null, used: 0.006 } },
        usd: { limit: 0.01, used: 0.006, remaining: 0.004 }
      },
      now
    )
    expect(subCentBalance).toMatchObject({
      status: 'ok',
      session: null,
      weekly: null,
      prepaidBalance: {
        available: true,
        entries: [{ currencyCode: 'USD', total: 0, granted: 0, toppedUp: 0 }]
      }
    })

    // Extreme remaining values must stay finite after two-decimal rounding, and small epoch ISO
    // timestamps must not be double-parsed into milliseconds * 1000.
    const edgeQuota = parseCustomEndpointKeyQuota(
      {
        object: 'api_key_quota',
        key: { status: 'active', expired: false },
        windows: { '5h': { limit: 10, used: 2, reset_at: '1970-01-02T00:00:00Z' } },
        usd: { limit: 1e307, used: 0, remaining: 1e307 }
      },
      now
    )
    expect(edgeQuota?.session?.resetsAt).toBe(86_400_000)
    expect(Number.isFinite(edgeQuota?.prepaidBalance?.entries[0]?.total)).toBe(true)

    expect(
      parseCustomEndpointKeyQuota({
        object: 'api_key_quota',
        key: { status: 'active', expired: false },
        windows: { '5h': { limit: null, used: 3.23 } },
        usd: { limit: null, used: 2003.82, remaining: null }
      })
    ).toBeNull()
  })
})

describe('fetchActiveClaudeRateLimits and RateLimitService with custom endpoints', () => {
  it('prefers explicit relay auth over a saved OAuth login and enforces redirect=error through settings.json proxy', async () => {
    oauth.token = 'saved-oauth-token'
    writeJson(join(configDir, 'settings.json'), {
      env: {
        ANTHROPIC_BASE_URL: 'https://relay.example/tenant/v1',
        ANTHROPIC_AUTH_TOKEN: 'relay-token-1',
        HTTPS_PROXY: 'http://127.0.0.1:7890'
      }
    })
    const seen: {
      url: string
      redirect?: RequestRedirect
      cache?: RequestCache
      auth: string | null
    }[] = []
    setMainHttpClient({
      fetch: async () => {
        throw new Error('direct fetch must not bypass settings.json proxy or call Anthropic OAuth')
      },
      fetchThroughProxy: async (_proxy, url, init) => {
        const headers = new Headers(init?.headers)
        seen.push({
          url,
          redirect: init?.redirect,
          cache: init?.cache,
          auth: headers.get('authorization')
        })
        return Response.json({
          object: 'key_seats',
          seats: [
            {
              no: 1,
              tier: 'Max 5x',
              w5h: { used: 0.14, reset_at: '2026-12-12T19:40:00Z' },
              w7d: { used: 0.05, reset_at: '2026-12-19T07:00:00Z' }
            }
          ]
        })
      },
      proxySession: () => null
    })

    const usage = await fetchActiveClaudeRateLimits({
      includeResetGrants: false,
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })

    expect(seen).toEqual([
      {
        url: 'https://relay.example/tenant/quota-api/seats',
        redirect: 'error',
        cache: 'no-store',
        auth: 'Bearer relay-token-1'
      }
    ])
    expect(usage).toMatchObject({
      status: 'ok',
      planType: 'Max 5x',
      session: { usedPercent: 14, windowMinutes: 300 },
      weekly: { usedPercent: 5, windowMinutes: 10080 },
      usageMetadata: { source: 'web', authProvenance: 'system' }
    })
    expect(usage.usageMetadata?.credentialSource).toMatch(/^custom-endpoint:[0-9a-f]{16}$/u)
  })

  it('blocks probes for non-loopback HTTP, custom Authorization headers, Bedrock, official hosts, and declined keys', async () => {
    const fetchSpy = vi.fn(async () => Response.json({}))
    setMainHttpClient({ fetch: fetchSpy, proxySession: () => null })

    const blockedEnvs: Record<string, string>[] = [
      { ANTHROPIC_BASE_URL: 'http://plaintext-relay.example', ANTHROPIC_AUTH_TOKEN: 'tok' },
      {
        ANTHROPIC_BASE_URL: 'https://relay.example',
        ANTHROPIC_AUTH_TOKEN: 'inherited-tok',
        ANTHROPIC_CUSTOM_HEADERS: 'X-Trace: 1\nAuthorization: Bearer custom-override'
      },
      { ANTHROPIC_BASE_URL: 'https://api.anthropic.com', ANTHROPIC_AUTH_TOKEN: 'sk-ant-1' },
      {
        ANTHROPIC_BASE_URL: 'https://relay.example',
        ANTHROPIC_AUTH_TOKEN: 'tok',
        CLAUDE_CODE_USE_BEDROCK: '1'
      }
    ]
    for (const env of blockedEnvs) {
      writeJson(join(configDir, 'settings.json'), { env })
      const res = await fetchActiveClaudeRateLimits({
        includeResetGrants: false,
        authPreparation: { configDir, envPatch: {}, provenance: 'system' }
      })
      expect(res.error).toBe(CLAUDE_NON_SUBSCRIPTION_USAGE_MESSAGE)
      expect(res.usageMetadata?.apiKeyBilling).toBe(true)
    }

    const declinedKey = 'sk-declined-key-ends-0123456789'
    writeJson(join(homeDir, '.claude.json'), {
      customApiKeyResponses: { rejected: [declinedKey.slice(-20)] }
    })
    writeJson(join(configDir, 'settings.json'), {
      env: { ANTHROPIC_BASE_URL: 'https://relay.example', ANTHROPIC_API_KEY: declinedKey }
    })
    await fetchActiveClaudeRateLimits({
      includeResetGrants: false,
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })

    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('scopes 429 Retry-After to the rate-limited relay without blocking a newly configured relay', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2026-12-12T16:00:00Z'))

    // 1. 429 on /quota-api/seats stops immediately and holds only that relay without polluting slot retryAtMs.
    writeJson(join(configDir, 'settings.json'), {
      env: { ANTHROPIC_BASE_URL: 'https://limited-1.example', ANTHROPIC_AUTH_TOKEN: 'tok-1' }
    })
    const seenUrls: string[] = []
    setMainHttpClient({
      fetch: async (url) => {
        seenUrls.push(url)
        return new Response('slow down', { status: 429, headers: { 'retry-after': '120' } })
      },
      proxySession: () => null
    })
    const first = await fetchActiveClaudeRateLimits({
      includeResetGrants: false,
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })
    expect(seenUrls).toEqual(['https://limited-1.example/quota-api/seats'])
    expect(first.usageMetadata).toMatchObject({
      failureKind: 'rate-limited',
      apiKeyBilling: true
    })
    expect(first.usageMetadata?.retryAtMs).toBeUndefined()

    // Automatic re-probe of the same relay within Retry-After does not hit the network.
    await fetchActiveClaudeRateLimits({
      includeResetGrants: false,
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })
    expect(seenUrls).toEqual(['https://limited-1.example/quota-api/seats'])

    // 2. Switching to a different relay probes immediately; 503 on seats + 429 on key quota holds relay #2.
    writeJson(join(configDir, 'settings.json'), {
      env: { ANTHROPIC_BASE_URL: 'https://limited-2.example', ANTHROPIC_AUTH_TOKEN: 'tok-2' }
    })
    let relay2Calls = 0
    setMainHttpClient({
      fetch: async (url) => {
        relay2Calls += 1
        return url.endsWith('/quota-api/seats')
          ? new Response('unavailable', { status: 503 })
          : new Response('slow down', { status: 429, headers: { 'retry-after': '90' } })
      },
      proxySession: () => null
    })
    const second = await fetchActiveClaudeRateLimits({
      includeResetGrants: false,
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })
    expect(relay2Calls).toBe(2)
    expect(second.usageMetadata).toMatchObject({
      failureKind: 'rate-limited',
      apiKeyBilling: true
    })

    // Automatic re-probe of relay #2 within its 90s hold sends no network requests.
    await fetchActiveClaudeRateLimits({
      includeResetGrants: false,
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })
    expect(relay2Calls).toBe(2)

    // 3. Forced retry getting a headerless 429 must not shorten an active longer server Retry-After hold.
    writeJson(join(configDir, 'settings.json'), {
      env: { ANTHROPIC_BASE_URL: 'https://limited-1.example', ANTHROPIC_AUTH_TOKEN: 'tok-1' }
    })
    let forcedRetryCalls = 0
    setMainHttpClient({
      fetch: async () => {
        forcedRetryCalls += 1
        return new Response('slow down', { status: 429 })
      },
      proxySession: () => null
    })
    await fetchActiveClaudeRateLimits({
      includeResetGrants: false,
      ignoreUnsupportedCustomEndpointHold: true,
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })
    expect(forcedRetryCalls).toBe(1)
    vi.advanceTimersByTime(90_000)
    await fetchActiveClaudeRateLimits({
      includeResetGrants: false,
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })
    // Still within the original 120s Retry-After hold, so no automatic probe is sent at 90s.
    expect(forcedRetryCalls).toBe(1)

    // 4. 429 without Retry-After still records a default relay-local hold without blocking another relay.
    writeJson(join(configDir, 'settings.json'), {
      env: {
        ANTHROPIC_BASE_URL: 'https://limited-no-header.example',
        ANTHROPIC_AUTH_TOKEN: 'tok-3'
      }
    })
    let relay3Calls = 0
    setMainHttpClient({
      fetch: async () => {
        relay3Calls += 1
        return new Response('slow down', { status: 429 })
      },
      proxySession: () => null
    })
    const third = await fetchActiveClaudeRateLimits({
      includeResetGrants: false,
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })
    expect(third.usageMetadata?.failureKind).toBe('rate-limited')
    expect(relay3Calls).toBe(1)

    await fetchActiveClaudeRateLimits({
      includeResetGrants: false,
      authPreparation: { configDir, envPatch: {}, provenance: 'system' }
    })
    expect(relay3Calls).toBe(1)

    // Switching from an untagged live subscription reading to a custom relay counts as a provenance change,
    // while an unidentified refresh error (no credentialSource) preserves the previous relay reading.
    expect(
      hasKnownProvenanceChange(
        {
          provider: 'claude',
          session: { usedPercent: 80, windowMinutes: 300, resetsAt: null, resetDescription: null },
          weekly: null,
          updatedAt: Date.now(),
          error: null,
          status: 'ok',
          usageMetadata: { source: 'live-session', authProvenance: 'system' }
        },
        third
      )
    ).toBe(true)
    expect(
      hasKnownProvenanceChange(third, {
        provider: 'claude',
        session: null,
        weekly: null,
        updatedAt: Date.now(),
        error: 'Unknown error',
        status: 'error'
      })
    ).toBe(false)
  })

  it('bypasses unsupported hold on manual Refresh and invalidates stale quota when relay credentials change', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2026-12-12T16:00:00Z'))

    writeJson(join(configDir, 'settings.json'), {
      env: { ANTHROPIC_BASE_URL: 'https://switchable.example', ANTHROPIC_AUTH_TOKEN: 'tok-a' }
    })
    let mode: 'unsupported' | 'ok' | 'outage' = 'unsupported'
    let calls = 0
    setMainHttpClient({
      fetch: async (url) => {
        calls += 1
        if (mode === 'unsupported') {
          return url.endsWith('/quota-api/seats')
            ? new Response('x'.repeat(600 * 1024), { status: 200 })
            : new Response('not found', { status: 404 })
        }
        if (mode === 'outage') {
          return new Response('bad gateway', { status: 502 })
        }
        return Response.json({
          object: 'key_seats',
          seats: [
            {
              no: 1,
              tier: 'Max 5x',
              w5h: { used: 0.25, reset_at: '2026-12-12T19:40:00Z' },
              w7d: { used: 0.1, reset_at: '2026-12-19T07:00:00Z' }
            }
          ]
        })
      },
      proxySession: () => null
    })

    const service = new RateLimitService()
    try {
      service.setClaudeAuthPreparationResolver(async () => ({
        configDir,
        envPatch: {},
        provenance: 'system',
        runtime: 'host'
      }))

      const waitForClaudeSettled = (): Promise<void> =>
        new Promise((resolve) => {
          const off = service.onStateChange(({ rateLimits }) => {
            if (rateLimits.claude && rateLimits.claude.status !== 'fetching') {
              off()
              resolve()
            }
          })
        })

      // Initial automatic refresh marks relay unsupported and holds off repeat probes.
      let settled = waitForClaudeSettled()
      expect(service.requestUsageReading('claude')).toBe(true)
      await settled
      expect((await service.getState()).claude?.error).toBe(CLAUDE_NON_SUBSCRIPTION_USAGE_MESSAGE)
      expect(calls).toBe(2)

      // Later automatic retry (within the 15-minute unsupported hold) must not re-probe the relay.
      vi.advanceTimersByTime(5 * 60_000)
      settled = waitForClaudeSettled()
      expect(service.requestUsageReading('claude')).toBe(true)
      await settled
      await service.getState()
      expect(calls).toBe(2)

      // Manual refresh (force=true) bypasses the unsupported hold and picks up live quota.
      mode = 'ok'
      const refreshed = await service.refresh(['claude'])
      expect(refreshed.claude).toMatchObject({
        status: 'ok',
        planType: 'Max 5x',
        session: { usedPercent: 25 }
      })

      // An older subscription statusline receipt for the same home must not overwrite relay quota.
      service.ingestLiveClaudeRateLimits({
        configDir,
        sessionId: 'old-oauth-session',
        fiveHour: { used_percentage: 88, resets_at: Date.parse('2026-12-12T20:00:00Z') },
        sevenDay: null
      })
      expect((await service.getState()).claude).toMatchObject({
        status: 'ok',
        planType: 'Max 5x',
        session: { usedPercent: 25 }
      })

      // Switching relay key + transient 502 must not carry forward the old key's windows.
      writeJson(join(configDir, 'settings.json'), {
        env: { ANTHROPIC_BASE_URL: 'https://switchable.example', ANTHROPIC_AUTH_TOKEN: 'tok-b' }
      })
      mode = 'outage'
      const afterSwitch = await service.refresh(['claude'])
      expect(afterSwitch.claude).toMatchObject({
        status: 'error',
        session: null,
        weekly: null
      })
    } finally {
      service.stop()
    }
  })

  it('honors saved proxy on headless hosts and blocks plaintext loopback relays when proxied', async () => {
    const proxySpy = vi.fn(async (_proxy, url: string) => {
      expect(url).toBe('https://headless-relay.example/quota-api/seats')
      return Response.json({
        object: 'key_seats',
        seats: [{ no: 1, tier: 'Max 5x', w5h: { used: 0.2, reset_at: '2026-12-12T19:40:00Z' } }]
      })
    })
    setMainHttpClient({
      appliesConfiguredProxy: false,
      fetch: async () => {
        throw new Error('headless fetch must not bypass saved networkProxySettings')
      },
      fetchThroughProxy: proxySpy,
      proxySession: () => null
    })

    writeJson(join(configDir, 'settings.json'), {
      env: { ANTHROPIC_BASE_URL: 'https://headless-relay.example', ANTHROPIC_AUTH_TOKEN: 'tok-h' }
    })
    const ok = await fetchActiveClaudeRateLimits({
      includeResetGrants: false,
      networkProxySettings: { httpProxyUrl: 'http://proxy.corp.example:8080' },
      authPreparation: { configDir, envPatch: {}, provenance: 'system', runtime: 'host' }
    })
    expect(proxySpy).toHaveBeenCalledTimes(1)
    expect(ok).toMatchObject({ status: 'ok', session: { usedPercent: 20 } })

    // Plaintext HTTP loopback relay must not send bearer tokens over a proxied route.
    writeJson(join(configDir, 'settings.json'), {
      env: {
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8080',
        ANTHROPIC_AUTH_TOKEN: 'tok-local',
        HTTP_PROXY: 'http://proxy.corp.example:8080'
      }
    })
    const blocked = await fetchActiveClaudeRateLimits({
      includeResetGrants: false,
      authPreparation: { configDir, envPatch: {}, provenance: 'system', runtime: 'host' }
    })
    expect(proxySpy).toHaveBeenCalledTimes(1)
    expect(blocked.error).toBe(CLAUDE_NON_SUBSCRIPTION_USAGE_MESSAGE)
  })

  it('treats an aborted mid-body stream as transient and unblocks stalled proxy requests', async () => {
    writeJson(join(configDir, 'settings.json'), {
      env: {
        ANTHROPIC_BASE_URL: 'https://stalled-body.example',
        ANTHROPIC_AUTH_TOKEN: 'tok-stream'
      }
    })
    let bodyCalls = 0
    const bodyAbort = new AbortController()
    setMainHttpClient({
      fetch: async () => {
        bodyCalls += 1
        if (bodyCalls === 1) {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"object":"key_seats"'))
              queueMicrotask(() => bodyAbort.abort())
            }
          })
          return new Response(stream, { status: 200 })
        }
        return Response.json({
          object: 'key_seats',
          seats: [{ no: 1, tier: 'Max 5x', w5h: { used: 0.15, reset_at: '2026-12-12T19:40:00Z' } }]
        })
      },
      proxySession: () => null
    })

    const abortedBody = await fetchActiveClaudeRateLimits({
      includeResetGrants: false,
      signal: bodyAbort.signal,
      authPreparation: { configDir, envPatch: {}, provenance: 'system', runtime: 'host' }
    })
    expect(abortedBody).toMatchObject({ status: 'error', error: 'Rate-limit fetch aborted' })

    const afterBodyAbort = await fetchActiveClaudeRateLimits({
      includeResetGrants: false,
      authPreparation: { configDir, envPatch: {}, provenance: 'system', runtime: 'host' }
    })
    expect(afterBodyAbort).toMatchObject({ status: 'ok', session: { usedPercent: 15 } })

    writeJson(join(configDir, 'settings.json'), {
      env: {
        ANTHROPIC_BASE_URL: 'https://stalled-proxy.example',
        ANTHROPIC_AUTH_TOKEN: 'tok-stalled',
        HTTPS_PROXY: 'http://127.0.0.1:7890'
      }
    })
    let proxyCalls = 0
    const controller = new AbortController()
    setMainHttpClient({
      fetch: async () => new Response('unexpected', { status: 500 }),
      fetchThroughProxy: () => {
        proxyCalls += 1
        if (proxyCalls === 1) {
          queueMicrotask(() => controller.abort())
          return new Promise<Response>(() => undefined)
        }
        return Promise.resolve(
          Response.json({
            object: 'key_seats',
            seats: [
              {
                no: 1,
                tier: 'Max 5x',
                w5h: { used: 0.1, reset_at: '2026-12-12T19:40:00Z' }
              }
            ]
          })
        )
      },
      proxySession: () => null
    })

    const aborted = await fetchActiveClaudeRateLimits({
      includeResetGrants: false,
      signal: controller.signal,
      authPreparation: { configDir, envPatch: {}, provenance: 'system', runtime: 'host' }
    })
    expect(aborted).toMatchObject({ status: 'error', error: 'Rate-limit fetch aborted' })

    const recovered = await fetchActiveClaudeRateLimits({
      includeResetGrants: false,
      authPreparation: { configDir, envPatch: {}, provenance: 'system', runtime: 'host' }
    })
    expect(recovered).toMatchObject({ status: 'ok', session: { usedPercent: 10 } })
  })
})
