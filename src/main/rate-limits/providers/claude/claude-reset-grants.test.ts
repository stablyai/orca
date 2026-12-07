import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../../network/http-client'
import { PROXY_ENVIRONMENT_KEYS } from '../../../../shared/network/network-proxy'
import {
  getClaudeResetOffers,
  isRetryableClaudeResetOutcome,
  summarizeClaudeResetCredits,
  type ClaudeResetGrant
} from '../../../../shared/agent-usage/rate-limits/claude-reset-grants'
import { clearClaudeResetGrantBackoffForTests, parseClaudeResetGrants } from './claude-reset-grants'
import { claimClaudeResetGrant, resolveClaudeOrganizationUuid } from './claude-reset-grant-client'
import { fetchActiveClaudeRateLimits } from './claude-active-usage-fetch'
import { RateLimitService } from '../../service/rate-limit-service'
import type * as ProxyModule from './claude-settings-proxy'

const proxyHook = vi.hoisted(() => ({
  override: null as null | (() => Promise<null>)
}))

vi.mock('./claude-settings-proxy', async (importOriginal) => {
  const actual = await importOriginal<typeof ProxyModule>()
  return {
    ...actual,
    readClaudeSettingsProxy: (...args: Parameters<typeof actual.readClaudeSettingsProxy>) =>
      proxyHook.override ? proxyHook.override() : actual.readClaudeSettingsProxy(...args)
  }
})

vi.mock('./claude-oauth-credentials', () => ({
  readClaudeOAuthCredentials: async () => ({ token: 'test-token', source: 'credentials-file' }),
  resolveClaudeOAuthCredentialReadOptions: () => undefined
}))

const NOW = Date.parse('2026-12-06T12:00:00Z')
const EARLY = '2026-12-10T00:00:00Z'
const LATE = '2026-12-20T00:00:00Z'
const PAST = '2026-12-01T00:00:00Z'

let tempDir: string

beforeEach(() => {
  for (const key of PROXY_ENVIRONMENT_KEYS) {
    vi.stubEnv(key, '')
  }
  clearClaudeResetGrantBackoffForTests()
  tempDir = mkdtempSync(join(tmpdir(), 'orca-claude-reset-'))
})

afterEach(() => {
  proxyHook.override = null
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  setMainHttpClient(null)
  rmSync(tempDir, { recursive: true, force: true })
})

describe('parseClaudeResetGrants', () => {
  it('drops ineligible, unusable, paused, expired, zero-left, and malformed-id grants and preserves server order', () => {
    expect(parseClaudeResetGrants(null, NOW)).toBeNull()
    expect(parseClaudeResetGrants({ eligible: false, grants: [] }, NOW)).toBeNull()
    expect(
      parseClaudeResetGrants(
        {
          eligible: true,
          grants: [
            {
              id: 'paused_1',
              resets_left: 1,
              paused: true,
              usable_now: true,
              clears: ['five_hour']
            },
            {
              id: 'expired_1',
              resets_left: 1,
              ends_at: PAST,
              usable_now: true,
              clears: ['five_hour']
            },
            { id: 'not_usable', resets_left: 1, usable_now: false, clears: ['five_hour'] },
            { id: 'zero_left', resets_left: 0, usable_now: true, clears: ['five_hour'] },
            { id: '../bad/id', resets_left: 2, usable_now: true, clears: ['five_hour'] }
          ]
        },
        NOW
      )
    ).toBeNull()

    const parsed = parseClaudeResetGrants(
      {
        eligible: true,
        exhausted: ['five_hour', 'unknown_limit'],
        next_grant_id: 'g_second',
        grants: [
          { id: '../escape', resets_left: 1, usable_now: true, clears: ['five_hour'] },
          { id: 'g_first', resets_left: 1, ends_at: LATE, usable_now: true, clears: ['five_hour'] },
          {
            id: 'g_second',
            resets_left: 2,
            ends_at: EARLY,
            usable_now: true,
            type: 'session',
            clears: ['five_hour']
          },
          {
            id: 'g_weekly',
            resets_left: 1,
            ends_at: LATE,
            usable_now: true,
            clears: ['seven_day']
          },
          {
            id: 'g_fable',
            resets_left: 1,
            ends_at: LATE,
            usable_now: true,
            gives_back_weekly: true,
            clears: ['seven_day_overage_included']
          },
          {
            id: 'g_full',
            resets_left: 1,
            ends_at: null,
            usable_now: true,
            clears: ['five_hour', 'seven_day']
          }
        ]
      },
      NOW
    )
    expect(parsed?.exhausted).toEqual(['five_hour'])
    expect(parsed?.nextGrantId).toBe('g_second')
    expect(parsed?.grants.map((g) => [g.id, g.kind, g.resetsLeft])).toEqual([
      ['g_first', 'session', 1],
      ['g_second', 'session', 2],
      ['g_weekly', 'weekly', 1],
      ['g_fable', 'fable', 1],
      ['g_full', 'full', 1]
    ])
    expect(summarizeClaudeResetCredits(parsed!)).toEqual({
      availableCount: 6,
      nextExpiresAt: Date.parse(EARLY)
    })

    // Deduplicates clears/exhausted and caps parsed grants at 64.
    const dupes = Array.from({ length: 100 }, () => 'five_hour')
    const manyGrants = Array.from({ length: 80 }, (_, idx) => ({
      id: `g_${idx}`,
      resets_left: 1,
      usable_now: true,
      clears: dupes
    }))
    const bounded = parseClaudeResetGrants(
      { eligible: true, exhausted: dupes, grants: manyGrants },
      NOW
    )
    expect(bounded?.grants).toHaveLength(64)
    expect(bounded?.exhausted).toEqual(['five_hour'])
    expect(bounded?.grants[0]?.clears).toEqual(['five_hour'])
  })
})

describe('getClaudeResetOffers', () => {
  it('picks within a kind in server order unless nextGrantId matches, orders kinds like Claude Code, and filters expired/reset windows', () => {
    const grants: ClaudeResetGrant[] = [
      {
        id: 'g_late_first',
        kind: 'session',
        resetsLeft: 1,
        endsAt: Date.parse(LATE),
        clears: ['five_hour']
      },
      {
        id: 'g_early_second',
        kind: 'session',
        resetsLeft: 2,
        endsAt: Date.parse(EARLY),
        clears: ['five_hour']
      },
      {
        id: 'g_fable',
        kind: 'fable',
        resetsLeft: 1,
        endsAt: Date.parse(LATE),
        clears: ['seven_day_overage_included']
      },
      {
        id: 'g_full',
        kind: 'full',
        resetsLeft: 1,
        endsAt: Date.parse(LATE),
        clears: ['five_hour', 'seven_day']
      },
      {
        id: 'g_weekly',
        kind: 'weekly',
        resetsLeft: 1,
        endsAt: Date.parse(LATE),
        clears: ['seven_day']
      }
    ]

    expect(
      getClaudeResetOffers(
        {
          session: { usedPercent: 100 },
          weekly: { usedPercent: 40 },
          claudeResetGrants: { grants, exhausted: ['five_hour'] }
        },
        NOW
      ).map((o) => [o.kind, o.grantId, o.resetsLeft])
    ).toEqual([
      ['session', 'g_late_first', 3],
      ['full', 'g_full', 1]
    ])
    expect(
      getClaudeResetOffers(
        {
          session: { usedPercent: 100 },
          claudeResetGrants: { grants, exhausted: ['five_hour'], nextGrantId: 'g_early_second' }
        },
        NOW
      )[0]?.grantId
    ).toBe('g_early_second')
    expect(
      getClaudeResetOffers(
        {
          session: { usedPercent: 10 },
          weekly: { usedPercent: 100 },
          claudeResetGrants: { grants, exhausted: ['seven_day'] }
        },
        NOW
      ).map((o) => o.kind)
    ).toEqual(['weekly', 'full', 'fable'])
    expect(
      getClaudeResetOffers(
        {
          session: { usedPercent: 100, resetsAt: Date.parse(PAST) },
          claudeResetGrants: { grants, exhausted: ['five_hour'] }
        },
        NOW
      )
    ).toEqual([])
  })
})

describe('fetchActiveClaudeRateLimits grant read gating and 429 backoff', () => {
  it('reads grants only for active host at 100% with unchanged headers and honors 429 Retry-After backoff', async () => {
    const requests: { url: string; headers: Record<string, string> }[] = []
    let percent = 100
    let grantStatus = 200
    setMainHttpClient({
      fetch: async (input, init) => {
        const url = String(input)
        requests.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()) })
        if (url.includes('cedar_ember=1&skip_spend=1')) {
          if (grantStatus === 429) {
            return new Response('rate limited', { status: 429, headers: { 'Retry-After': '3600' } })
          }
          if (grantStatus !== 200) {
            return new Response('err', { status: grantStatus })
          }
          return Response.json({
            cedar_ember: {
              eligible: true,
              exhausted: ['five_hour'],
              grants: [
                {
                  id: 'g_session',
                  resets_left: 2,
                  ends_at: LATE,
                  usable_now: true,
                  clears: ['five_hour']
                }
              ]
            }
          })
        }
        return Response.json({ five_hour: { utilization: percent, resets_at: EARLY } })
      },
      proxySession: () => null
    })

    const auth = {
      configDir: tempDir,
      envPatch: { CLAUDE_CONFIG_DIR: tempDir },
      provenance: 'profile:a1'
    }
    await fetchActiveClaudeRateLimits({ includeResetGrants: false, authPreparation: auth })
    await fetchActiveClaudeRateLimits({ authPreparation: { ...auth, runtime: 'wsl' } })
    percent = 45
    await fetchActiveClaudeRateLimits({ authPreparation: auth })
    expect(requests.every((r) => r.url === 'https://api.anthropic.com/api/oauth/usage')).toBe(true)

    requests.length = 0
    percent = 100
    const active = await fetchActiveClaudeRateLimits({ authPreparation: auth })
    expect(requests.map((r) => r.url)).toEqual([
      'https://api.anthropic.com/api/oauth/usage',
      'https://api.anthropic.com/api/oauth/usage?cedar_ember=1&skip_spend=1'
    ])
    expect(requests[1].headers['user-agent']).toBe('claude-code/2.1.0')
    expect(requests[1].headers['x-app']).toBeUndefined()
    expect(active.claudeResetGrants?.grants.map((g) => g.id)).toEqual(['g_session'])

    // 429 on grant discovery records Retry-After backoff while keeping main usage ok, even past 64 scopes.
    requests.length = 0
    grantStatus = 429
    for (let pass = 0; pass < 2; pass += 1) {
      for (let i = 0; i < 65; i += 1) {
        const res = await fetchActiveClaudeRateLimits({
          authPreparation: { ...auth, configDir: `${tempDir}/scope-${i}` }
        })
        expect(res.status).toBe('ok')
      }
    }
    expect(requests.filter((r) => r.url.includes('cedar_ember=1'))).toHaveLength(65)
  })
})

describe('claimClaudeResetGrant and org UUID folder isolation', () => {
  it('isolates managed orgUuid folders, rejects malformed ids before HTTP, and maps outcomes without token refresh', async () => {
    const accountDir = join(tempDir, 'managed-account')
    const emptyDir = join(tempDir, 'empty-managed')
    mkdirSync(accountDir, { recursive: true })
    mkdirSync(emptyDir, { recursive: true })
    writeFileSync(
      join(accountDir, '.claude.json'),
      JSON.stringify({
        oauthAccount: { emailAddress: 'alice@example.test', organizationUuid: 'org-1234' }
      })
    )
    expect(
      await resolveClaudeOrganizationUuid({
        configDir: accountDir,
        envPatch: { CLAUDE_CONFIG_DIR: accountDir },
        provenance: 'profile:a1'
      })
    ).toBe('org-1234')
    expect(
      await resolveClaudeOrganizationUuid({
        configDir: emptyDir,
        envPatch: { CLAUDE_CONFIG_DIR: emptyDir },
        provenance: 'profile:a2'
      })
    ).toBeNull()
    expect(
      await resolveClaudeOrganizationUuid({
        configDir: accountDir,
        envPatch: {},
        provenance: 'profile:a3'
      })
    ).toBeNull()

    const calls: { url: string; body: unknown; headers: Record<string, string> }[] = []
    let nextResponse: () => Response | Promise<Response> = () =>
      Response.json({ result: 'reset', resets_left: 1, cleared: ['five_hour'] })
    setMainHttpClient({
      fetch: async (input, init) => {
        calls.push({
          url: String(input),
          body: init?.body ? JSON.parse(String(init.body)) : null,
          headers: Object.fromEntries(new Headers(init?.headers).entries())
        })
        return nextResponse()
      },
      proxySession: () => null
    })

    expect(
      await claimClaudeResetGrant({
        token: 'tok',
        organizationUuid: '../admin',
        grantId: 'g_1',
        requestId: 'req-1'
      })
    ).toBe('authError')
    expect(
      await claimClaudeResetGrant({
        token: 'tok',
        organizationUuid: 'org-1',
        grantId: 'BAD/GRANT',
        requestId: 'req-1'
      })
    ).toBe('failed')
    expect(
      await claimClaudeResetGrant({
        token: 'tok',
        organizationUuid: 'org-1',
        grantId: 'g_1',
        requestId: 'bad id!'
      })
    ).toBe('failed')
    expect(calls).toHaveLength(0)

    expect(
      await claimClaudeResetGrant({
        token: 'tok',
        organizationUuid: 'org-1',
        grantId: 'g_1',
        requestId: 'req-1'
      })
    ).toBe('reset')
    expect(calls[0].url).toBe('https://api.anthropic.com/api/organizations/org-1/reset_rate_limits')
    expect(calls[0].body).toEqual({ program: 'cedar_ember', grant_id: 'g_1', request_id: 'req-1' })
    expect(calls[0].headers['user-agent']).toBe('claude-code/2.1.0')
    expect(calls[0].headers['x-app']).toBeUndefined()

    const cases: [() => Response | Promise<Response>, string, boolean][] = [
      [() => Response.json({ result: 'unavailable', reason: 'not_next_grant' }), 'notNext', false],
      [() => Response.json({ result: 'new_server_status', reason: 'paused' }), 'unconfirmed', true],
      [() => new Response('Unauthorized', { status: 401 }), 'authError', false],
      [
        () => Response.json({ result: 'unavailable', reason: 'reset_unconfirmed' }),
        'unconfirmed',
        true
      ],
      [() => new Response('Too Many Requests', { status: 429 }), 'rateLimited', true],
      [() => Promise.reject(new Error('network reset')), 'failed', true]
    ]
    for (const [responder, expected, retryable] of cases) {
      nextResponse = responder
      const outcome = await claimClaudeResetGrant({
        token: 'tok',
        organizationUuid: 'org-1',
        grantId: 'g_1',
        requestId: 'req-1'
      })
      expect(outcome).toBe(expected)
      expect(isRetryableClaudeResetOutcome(outcome)).toBe(retryable)
    }
  })
})

describe('RateLimitService.useClaudeResetGrant lifetime, offer validity, and live-usage merge', () => {
  function setupService(options: {
    sessionPercent: () => number
    onPost?: () => Promise<Response> | Response
  }) {
    writeFileSync(
      join(tempDir, '.claude.json'),
      JSON.stringify({
        oauthAccount: { emailAddress: 'alice@example.test', organizationUuid: 'org-abc' }
      })
    )
    let getCount = 0
    let postCount = 0
    setMainHttpClient({
      fetch: async (input, init) => {
        const url = String(input)
        if (init?.method === 'POST') {
          postCount += 1
          return options.onPost
            ? options.onPost()
            : Response.json({ result: 'reset', resets_left: 1, cleared: ['five_hour'] })
        }
        getCount += 1
        if (url.includes('cedar_ember=1&skip_spend=1')) {
          return Response.json({
            cedar_ember: {
              eligible: true,
              exhausted: ['five_hour'],
              grants: [
                {
                  id: 'g_live',
                  resets_left: 2,
                  ends_at: LATE,
                  usable_now: true,
                  clears: ['five_hour']
                }
              ]
            }
          })
        }
        return Response.json({
          five_hour: { utilization: options.sessionPercent(), resets_at: EARLY },
          seven_day: { utilization: 35, resets_at: LATE }
        })
      },
      fetchThroughProxy: async () => {
        postCount += 1
        return Response.json({ result: 'reset', resets_left: 1 })
      },
      proxySession: () => null
    })
    let selectedAccountId: string | null = 'acct-1'
    const service = new RateLimitService()
    service.setSelectedHostClaudeAccountIdResolver(() => selectedAccountId)
    service.setClaudeAuthPreparationResolver(async () => ({
      configDir: tempDir,
      envPatch: { CLAUDE_CONFIG_DIR: tempDir },
      provenance: 'profile:acct-1',
      readingAccount: { accountId: 'acct-1', runtime: 'host', wslDistro: null }
    }))
    return {
      service,
      setSelected: (id: string | null) => {
        selectedAccountId = id
      },
      counts: () => ({ getCount, postCount })
    }
  }

  it('guards account/offer validity, aborts spend across account switch during proxy prep, and blocks post-stop refresh', async () => {
    let pct = 100
    const postGate = Promise.withResolvers<Response>()
    const { service, setSelected, counts } = setupService({
      sessionPercent: () => pct,
      onPost: () => postGate.promise
    })

    await service.refreshClaudeForTarget({ runtime: 'host', wslDistro: null }, true)
    expect((await service.getState()).claude?.claudeResetGrants?.grants[0]?.id).toBe('g_live')

    // Wrong accountId rejected in O(1) with zero roster/state scans and zero HTTP.
    const rosterSpy = vi.fn(() => [])
    service.setInactiveClaudeAccountsResolver(rosterSpy)
    const rejected = await service.useClaudeResetGrant({
      accountId: 'acct-other',
      grantId: 'g_live',
      requestId: 'req-1'
    })
    expect(rejected).toEqual({ outcome: 'staleOffer' })
    expect(rosterSpy).not.toHaveBeenCalled()
    expect(counts().postCount).toBe(0)

    // Account switch during async proxy preparation aborts before transport dispatch.
    const proxyStarted = Promise.withResolvers<void>()
    const proxyGate = Promise.withResolvers<null>()
    proxyHook.override = () => {
      proxyStarted.resolve()
      return proxyGate.promise
    }
    const switchedSpend = service.useClaudeResetGrant({
      accountId: 'acct-1',
      grantId: 'g_live',
      requestId: 'req-switch'
    })
    await proxyStarted.promise
    setSelected('acct-2')
    proxyHook.override = null
    proxyGate.resolve(null)
    expect((await switchedSpend).outcome).toBe('staleOffer')
    expect(counts().postCount).toBe(0)
    setSelected('acct-1')

    // Live reset to 0% (new window resets_at) makes cached grant stale before HTTP.
    service.ingestLiveClaudeRateLimits({
      configDir: tempDir,
      fiveHour: { used_percentage: 0, resets_at: Date.parse(LATE) / 1000 },
      sevenDay: { used_percentage: 35, resets_at: Date.parse(LATE) / 1000 }
    })
    expect(
      (
        await service.useClaudeResetGrant({
          accountId: 'acct-1',
          grantId: 'g_live',
          requestId: 'req-stale'
        })
      ).outcome
    ).toBe('staleOffer')
    expect(counts().postCount).toBe(0)

    // Re-exhaust, start spend, then stop service during in-flight POST: zero post-stop refreshes admitted.
    await service.refreshClaudeForTarget({ runtime: 'host', wslDistro: null }, true)
    const getsBeforeStop = counts().getCount
    const inFlight = service.useClaudeResetGrant({
      accountId: 'acct-1',
      grantId: 'g_live',
      requestId: 'req-stop'
    })
    await vi.waitFor(() => expect(counts().postCount).toBe(1))
    service.stop()
    postGate.resolve(Response.json({ result: 'reset', resets_left: 1, cleared: ['five_hour'] }))
    await inFlight
    expect(counts().getCount).toBe(getsBeforeStop)
  })
})
