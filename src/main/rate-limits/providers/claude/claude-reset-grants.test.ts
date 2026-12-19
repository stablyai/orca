import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../../network/http-client'
import { PROXY_ENVIRONMENT_KEYS } from '../../../../shared/network/network-proxy'
import {
  getClaudeResetOffers,
  isRetryableClaudeResetOutcome,
  type ClaudeResetGrant
} from '../../../../shared/agent-usage/rate-limits/claude-reset-grants'
import { claimClaudeResetGrant, resolveClaudeOrganizationUuid } from './claude-reset-grant-client'
import * as claudeUsage from './claude-active-usage-fetch'
import { supplementCodexRateLimitResetCredits } from '../codex/codex-reset-credit-client'
import { RateLimitService } from '../../service/rate-limit-service'
import type * as ProxyModule from './claude-settings-proxy'

const proxyHook: { override: null | (() => Promise<null>) } = vi.hoisted(() => ({
  override: null
}))

vi.mock('../../../codex-cli/command', () => ({
  resolveClaudeCommandAsync: async () => '/usr/local/bin/claude'
}))

vi.mock('../../../claude/cli-capabilities/claude-hook-event-versions', () => ({
  probeRecentClaudeCliVersion: async () => '2.1.337'
}))

vi.mock('../codex/codex-backend-auth', () => ({
  CODEX_BACKEND_TIMEOUT_MS: 10_000,
  getCodexBackendAuthHeaders: async () => ({
    Authorization: 'Bearer secret-codex-token',
    'ChatGPT-Account-Id': 'acct-secret'
  })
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
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  for (const key of PROXY_ENVIRONMENT_KEYS) {
    vi.stubEnv(key, '')
  }
  tempDir = mkdtempSync(join(tmpdir(), 'orca-claude-reset-'))
})

afterEach(() => {
  proxyHook.override = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  setMainHttpClient(null)
  rmSync(tempDir, { recursive: true, force: true })
})

describe('getClaudeResetOffers', () => {
  it('picks within a kind in server order unless nextGrantId matches, orders kinds like Claude Code, and filters expired/reset windows', () => {
    const mk = (
      id: string,
      kind: ClaudeResetGrant['kind'],
      clears: ClaudeResetGrant['clears'],
      resetsLeft = 1,
      endsAt = Date.parse(LATE)
    ): ClaudeResetGrant => ({ id, kind, resetsLeft, endsAt, clears })
    const grants: ClaudeResetGrant[] = [
      mk('g_late_first', 'session', ['five_hour']),
      mk('g_early_second', 'session', ['five_hour'], 2, Date.parse(EARLY)),
      mk('g_fable', 'fable', ['seven_day_overage_included']),
      mk('g_full', 'full', ['five_hour', 'seven_day']),
      mk('g_weekly', 'weekly', ['seven_day'])
    ]
    const fiveHr = { session: { usedPercent: 100 }, weekly: { usedPercent: 40 } }
    const offers = (u: Parameters<typeof getClaudeResetOffers>[0]) => getClaudeResetOffers(u, NOW)
    expect(
      offers({ ...fiveHr, claudeResetGrants: { grants, exhausted: ['five_hour'] } }).map((o) => [
        o.kind,
        o.grantId,
        o.resetsLeft
      ])
    ).toEqual([
      ['session', 'g_late_first', 3],
      ['full', 'g_full', 1]
    ])
    expect(
      offers({
        ...fiveHr,
        claudeResetGrants: { grants, exhausted: ['five_hour'], nextGrantId: 'g_early_second' }
      })[0]?.grantId
    ).toBe('g_early_second')
    expect(
      offers({
        session: { usedPercent: 10 },
        weekly: { usedPercent: 100 },
        claudeResetGrants: { grants, exhausted: ['seven_day'] }
      }).map((o) => o.kind)
    ).toEqual(['weekly', 'full', 'fable'])
    expect(
      offers({
        session: { usedPercent: 100, resetsAt: Date.parse(PAST) },
        claudeResetGrants: { grants, exhausted: ['five_hour'], atLimit: true }
      })
    ).toEqual([])
    // Trusts server exhausted/atLimit below 100% (e.g. 94% weekly with Fable exhausted).
    expect(
      offers({
        weekly: { usedPercent: 94 },
        claudeResetGrants: {
          grants,
          exhausted: ['seven_day_overage_included'],
          atLimit: true
        }
      }).map((o) => o.kind)
    ).toEqual(['fable'])
    expect(
      offers({
        weekly: { usedPercent: 94 },
        claudeResetGrants: { grants, exhausted: [], atLimit: true }
      }).map((o) => o.kind)
    ).toEqual(['session', 'weekly', 'fable', 'full'])
    expect(
      offers({
        weekly: { usedPercent: 45 },
        claudeResetGrants: { grants, exhausted: [], atLimit: false }
      })
    ).toEqual([])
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
    expect(calls[0].headers['user-agent']).toBe('Orca')
    expect(calls[0].headers['x-app']).toBeUndefined()

    // Unknown CLI version skips redeem without HTTP and logs a warn.
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const callsBeforeUnknown = calls.length
    expect(
      await claimClaudeResetGrant({
        token: 'tok',
        organizationUuid: 'org-1',
        grantId: 'g_1',
        requestId: 'req-unknown',
        cliVersion: null
      })
    ).toBe('failed')
    expect(calls).toHaveLength(callsBeforeUnknown)
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('version unknown'))

    // Ineligible redeem logs warn with sanitized reason without leaking token or email.
    warnSpy.mockClear()
    nextResponse = () =>
      Response.json({
        result: 'ineligible',
        reason: 'Account alice@example.test rejected token sk-ant-oat01-SECRET'
      })
    expect(
      await claimClaudeResetGrant({
        token: 'secret-redeem-token',
        organizationUuid: 'org-1',
        grantId: 'g_1',
        requestId: 'req-ineligible'
      })
    ).toBe('ineligible')
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('did not reset'),
      expect.objectContaining({ outcome: 'ineligible', reason: 'other' })
    )
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('alice@example.test')
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('sk-ant-oat01-SECRET')
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('secret-redeem-token')

    const cases: [() => Response | Promise<Response>, string, boolean][] = [
      [() => Response.json({ result: 'unavailable', reason: 'not_next_grant' }), 'notNext', false],
      [() => Response.json({ result: 'unavailable', reason: 'toString' }), 'unconfirmed', true],
      [() => Response.json({ result: 'new_server_status', reason: 'paused' }), 'unconfirmed', true],
      [() => new Response('Unauthorized', { status: 401 }), 'authError', false],
      [
        () => Response.json({ result: 'unavailable', reason: 'reset_unconfirmed' }),
        'unconfirmed',
        true
      ],
      [() => new Response('Too Many Requests', { status: 429 }), 'rateLimited', true],
      [() => Promise.reject(new Error('network reset')), 'unconfirmed', true],
      [
        () => Promise.reject(new DOMException('aborted after send', 'AbortError')),
        'unconfirmed',
        true
      ]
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
    grantExhausted: () => ClaudeResetGrant['clears']
    onPost?: () => Promise<Response> | Response
  }) {
    writeFileSync(
      join(tempDir, '.claude.json'),
      JSON.stringify({
        oauthAccount: { emailAddress: 'alice@example.test', organizationUuid: 'org-abc' }
      })
    )
    // Seed an existing offer independently of ordinary usage polls.
    const fetchUsage = claudeUsage.fetchActiveClaudeRateLimits
    vi.spyOn(claudeUsage, 'fetchActiveClaudeRateLimits').mockImplementation(async (args) => ({
      ...(await fetchUsage(args)),
      claudeResetGrants: {
        atLimit: true,
        exhausted: options.grantExhausted(),
        grants: [
          {
            id: 'g_live',
            kind: 'session',
            resetsLeft: 2,
            endsAt: Date.parse(LATE),
            clears: ['five_hour']
          }
        ]
      }
    }))
    let getCount = 0
    let postCount = 0
    setMainHttpClient({
      fetch: async (_input, init) => {
        if (init?.method === 'POST') {
          postCount += 1
          return options.onPost
            ? options.onPost()
            : Response.json({ result: 'reset', resets_left: 1, cleared: ['five_hour'] })
        }
        getCount += 1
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
    let exhaustedList: ClaudeResetGrant['clears'] = ['five_hour']
    const postGates = [
      Promise.withResolvers<Response>(),
      Promise.withResolvers<Response>(),
      Promise.withResolvers<Response>()
    ]
    let postIdx = 0
    const { service, setSelected, counts } = setupService({
      sessionPercent: () => pct,
      grantExhausted: () => exhaustedList,
      onPost: () => postGates[postIdx++].promise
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

    // Live rollover to a new window with nonzero usage (1% and later resets_at) clears cached exhaustion.
    await service.refreshClaudeForTarget({ runtime: 'host', wslDistro: null }, true)
    service.ingestLiveClaudeRateLimits({
      configDir: tempDir,
      fiveHour: { used_percentage: 1, resets_at: Date.parse(LATE) / 1000 },
      sevenDay: { used_percentage: 35, resets_at: Date.parse(LATE) / 1000 }
    })
    expect(
      (
        await service.useClaudeResetGrant({
          accountId: 'acct-1',
          grantId: 'g_live',
          requestId: 'req-rollover'
        })
      ).outcome
    ).toBe('staleOffer')
    expect(counts().postCount).toBe(0)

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

    // Static 0% session window does not wipe atLimit: true when weekly is still at limit.
    pct = 0
    exhaustedList = []
    await service.refreshClaudeForTarget({ runtime: 'host', wslDistro: null }, true)
    service.ingestLiveClaudeRateLimits({
      configDir: tempDir,
      fiveHour: { used_percentage: 0, resets_at: Date.parse(EARLY) / 1000 },
      sevenDay: { used_percentage: 35, resets_at: Date.parse(LATE) / 1000 }
    })
    expect((await service.getState()).claude?.claudeResetGrants?.atLimit).toBe(true)
    pct = 100

    // Live reset to 0% also clears atLimit when server sent { at_limit: true, exhausted: [] }.
    exhaustedList = []
    await service.refreshClaudeForTarget({ runtime: 'host', wslDistro: null }, true)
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
          requestId: 'req-atlimit-reset'
        })
      ).outcome
    ).toBe('staleOffer')
    expect(counts().postCount).toBe(0)
    exhaustedList = ['five_hour']

    // WSL target resolves typed staleOffer without rejecting.
    await service.refreshClaudeForTarget({ runtime: 'wsl', wslDistro: 'Ubuntu' }, false)
    expect(
      await service.useClaudeResetGrant({
        accountId: 'acct-1',
        grantId: 'g_live',
        requestId: 'req-wsl'
      })
    ).toEqual({ outcome: 'staleOffer' })

    // Mid-spend A -> B switch drops A's stale inactive cache and avoids polling B.
    service.setInactiveClaudeAccountsResolver(() => [
      { id: 'acct-1', home: tempDir },
      { id: 'acct-2', home: `${tempDir}/b` }
    ])
    await service.refreshClaudeForTarget({ runtime: 'host', wslDistro: null }, true)
    const switchInFlight = service.useClaudeResetGrant({
      accountId: 'acct-1',
      grantId: 'g_live',
      requestId: 'req-mid-ab'
    })
    await vi.waitFor(() => expect(counts().postCount).toBe(1))
    setSelected('acct-2')
    await service.refreshForClaudeAccountChange('acct-1')
    const getsAfterSwitchToB = counts().getCount
    postGates[0].resolve(Response.json({ result: 'reset', resets_left: 1, cleared: ['five_hour'] }))
    expect(await switchInFlight).toEqual({ outcome: 'reset' })
    expect(counts().getCount).toBe(getsAfterSwitchToB)
    expect(
      (await service.getState()).inactiveClaudeAccounts.find((a) => a.accountId === 'acct-1')
    ).toBeUndefined()

    // Mid-spend A -> B -> A switch bumps generation twice yet still refreshes active A on resolve.
    setSelected('acct-1')
    await service.refreshForClaudeAccountChange('acct-2')
    const switchBackInFlight = service.useClaudeResetGrant({
      accountId: 'acct-1',
      grantId: 'g_live',
      requestId: 'req-mid-aba'
    })
    await vi.waitFor(() => expect(counts().postCount).toBe(2))
    setSelected('acct-2')
    await service.refreshForClaudeAccountChange('acct-1')
    setSelected('acct-1')
    await service.refreshForClaudeAccountChange('acct-2')
    const getsBeforeResolve = counts().getCount
    pct = 0
    postGates[1].resolve(Response.json({ result: 'reset', resets_left: 1, cleared: ['five_hour'] }))
    const backResult = await switchBackInFlight
    expect(backResult.outcome).toBe('reset')
    expect(backResult.state?.claude?.session?.usedPercent).toBe(0)
    expect(counts().getCount).toBeGreaterThan(getsBeforeResolve)

    // Stop during in-flight POST blocks post-stop refresh.
    pct = 100
    await service.refreshClaudeForTarget({ runtime: 'host', wslDistro: null }, true)
    const getsBeforeStop = counts().getCount
    const stopInFlight = service.useClaudeResetGrant({
      accountId: 'acct-1',
      grantId: 'g_live',
      requestId: 'req-stop'
    })
    await vi.waitFor(() => expect(counts().postCount).toBe(3))
    service.stop()
    postGates[2].resolve(Response.json({ result: 'reset', resets_left: 1, cleared: ['five_hour'] }))
    await stopInFlight
    expect(counts().getCount).toBe(getsBeforeStop)
  })
})

describe('supplementCodexRateLimitResetCredits failure logging', () => {
  it('logs a warn on non-OK status or thrown error without leaking auth headers', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const baseLimits = {
      provider: 'codex' as const,
      session: {
        usedPercent: 100,
        resetsAt: Date.parse(EARLY),
        windowMinutes: 300,
        resetDescription: '5h'
      },
      weekly: null,
      updatedAt: NOW,
      error: null,
      status: 'ok' as const
    }

    const res503 = await supplementCodexRateLimitResetCredits(
      baseLimits,
      async () => new Response('down', { status: 503 })
    )
    expect(res503).toBe(baseLimits)
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[codex-reset-credits] read failed'),
      expect.objectContaining({ status: 503 })
    )

    warnSpy.mockClear()
    const resErr = await supplementCodexRateLimitResetCredits(baseLimits, async () => {
      throw new TypeError('network down')
    })
    expect(resErr).toBe(baseLimits)
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[codex-reset-credits] read failed'),
      expect.objectContaining({ error: 'TypeError' })
    )
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('secret-codex-token')
  })
})
