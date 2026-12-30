import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { formatRateLimitUserFacingError } from '../../../../shared/agent-usage/status-copy/rate-limit-user-facing-error'
import type * as GrokAuthModule from './grok-auth'
import type * as GrokCliUsageModule from './grok-cli-usage'
import { resetGrokCliUsageCachesForTests } from './grok-cli-usage'
import { fetchGrokRateLimits } from './grok-fetcher'

const fetchMock = vi.hoisted(() => vi.fn())
const rereadMocks = vi.hoisted(() => ({
  refreshGrokCliSession: undefined as typeof GrokCliUsageModule.refreshGrokCliSession | undefined,
  readGrokAuthSessionAsync: undefined as typeof GrokAuthModule.readGrokAuthSessionAsync | undefined
}))

vi.mock('../../../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: fetchMock })
}))
vi.mock('./grok-cli-usage', async (importOriginal) => {
  const actual = await importOriginal<typeof GrokCliUsageModule>()
  return {
    ...actual,
    refreshGrokCliSession: (...args: Parameters<typeof actual.refreshGrokCliSession>) =>
      (rereadMocks.refreshGrokCliSession ?? actual.refreshGrokCliSession)(...args)
  }
})
vi.mock('./grok-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof GrokAuthModule>()
  return {
    ...actual,
    readGrokAuthSessionAsync: (...args: Parameters<typeof actual.readGrokAuthSessionAsync>) =>
      (rereadMocks.readGrokAuthSessionAsync ?? actual.readGrokAuthSessionAsync)(...args)
  }
})

let grokHome: string
const originalGrokHome = process.env.GROK_HOME

function writeAuth(entries: Record<string, unknown>): void {
  writeFileSync(join(grokHome, 'auth.json'), JSON.stringify(entries))
}

const NOW = Date.UTC(2026, 11, 1, 12)
const expiry = (offsetMs: number): string => new Date(NOW + offsetMs).toISOString()
const cursorSession = {
  key: 'cursor-token',
  oidc_issuer: 'https://cursor.com',
  expires_at: expiry(86_400_000)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  resetGrokCliUsageCachesForTests()
  grokHome = mkdtempSync(join(tmpdir(), 'orca-grok-auth-'))
  process.env.GROK_HOME = grokHome
  fetchMock.mockReset()
  rereadMocks.refreshGrokCliSession = undefined
  rereadMocks.readGrokAuthSessionAsync = undefined
})

afterEach(() => {
  vi.useRealTimers()
  rmSync(grokHome, { recursive: true, force: true })
  if (originalGrokHome === undefined) {
    delete process.env.GROK_HOME
  } else {
    process.env.GROK_HOME = originalGrokHome
  }
})

const noCli = {
  resolveEnvironment: async () => ({}),
  resolveCommand: async () => null
}

it('reports a Cursor-only sign-in as unsupported without calling billing when grok CLI is unavailable', async () => {
  writeAuth({ 'cursor::session': cursorSession })

  const result = await fetchGrokRateLimits(noCli)

  expect(fetchMock).not.toHaveBeenCalled()
  expect(result.status).toBe('unavailable')
  expect(result.usageMetadata?.unsupportedUsage).toBe(true)
  expect(result.usageMetadata?.source).toBeUndefined()
  expect(result.usageMetadata?.failureKind).toBeUndefined()
  expect(formatRateLimitUserFacingError(result.error, (key) => key)).toBe(
    'auto.lib.rateLimits.errors.grokBuild2UsageUnsupported'
  )
})

const GROK_HELP_WITH_USAGE_AND_SESSIONS = `Usage: grok [options] [command]

Commands:
  usage     Show plan usage
  sessions  Manage sessions
`

it('reads Grok Build 2.0 usage from grok usage --json even when an expired xAI row sits beside cursor::session (#54210)', async () => {
  writeAuth({
    'https://auth.x.ai::client': { key: 'expired-xai', expires_at: expiry(-60_000) },
    'cursor::session': cursorSession
  })
  const runCommand = vi.fn(async ({ args }: { args?: readonly string[] }) => {
    if (args?.[0] === '--help') {
      return {
        code: 0,
        signal: null,
        stdout: GROK_HELP_WITH_USAGE_AND_SESSIONS,
        stderr: '',
        timedOut: false
      }
    }
    return {
      code: 0,
      signal: null,
      stdout: JSON.stringify({
        status: 'ok',
        plan: 'Premium',
        period: 'weekly',
        usedPercent: 26.11,
        resetsAt: '2026-12-06T14:10:02Z'
      }),
      stderr: '',
      timedOut: false
    }
  })

  const result = await fetchGrokRateLimits({
    resolveEnvironment: async () => ({}),
    resolveCommand: async () => '/usr/local/bin/grok',
    resolveCwd: () => grokHome,
    runCommand
  })

  expect(fetchMock).not.toHaveBeenCalled()
  expect(result.status).toBe('ok')
  expect(result.weekly?.usedPercent).toBe(26.11)
  expect(result.planType).toBe('Premium')
})

it.each([
  // A monthly window weeks out names its date, not a weekday that reads as this week.
  // Bun 1.5.0 formats the date/time separator as " at " while Node formats it as ", ".
  ['monthly', new Date(2026, 11, 29, 9), /^Dec 29(?:, | at )9:00 AM$/],
  ['weekly', new Date(2026, 11, 4, 9), /^Fri 9:00 AM$/]
])('says when a %s Grok window resets', async (period, resetsAt, description) => {
  writeAuth({ 'cursor::session': cursorSession })
  const result = await fetchGrokRateLimits({
    resolveEnvironment: async () => ({}),
    resolveCommand: async () => '/usr/local/bin/grok',
    resolveCwd: () => grokHome,
    runCommand: async ({ args }: { args?: readonly string[] }) => ({
      code: 0,
      signal: null,
      stdout:
        args?.[0] === '--help'
          ? GROK_HELP_WITH_USAGE_AND_SESSIONS
          : JSON.stringify({ status: 'ok', period, usedPercent: 40, resetsAt }),
      stderr: '',
      timedOut: false
    })
  })

  expect((result.monthly ?? result.weekly)?.resetDescription).toMatch(description)
})

it('returns error instead of unsupported when grok usage --json fails transiently', async () => {
  writeAuth({ 'cursor::session': cursorSession })
  const runCommand = vi.fn(async ({ args }: { args?: readonly string[] }) =>
    args?.[0] === '--help'
      ? {
          code: 0,
          signal: null,
          stdout: GROK_HELP_WITH_USAGE_AND_SESSIONS,
          stderr: '',
          timedOut: false
        }
      : { code: null, signal: 'SIGTERM' as const, stdout: '', stderr: '', timedOut: true }
  )

  const result = await fetchGrokRateLimits({
    resolveEnvironment: async () => ({}),
    resolveCommand: async () => '/usr/local/bin/grok',
    resolveCwd: () => grokHome,
    runCommand
  })

  expect(result.status).toBe('error')
  expect(result.usageMetadata?.unsupportedUsage).toBeUndefined()
})

it('does not mark missing Grok auth as unsupported usage', async () => {
  const result = await fetchGrokRateLimits()

  expect(fetchMock).not.toHaveBeenCalled()
  expect(result.status).toBe('unavailable')
  expect(result.usageMetadata?.unsupportedUsage).toBeUndefined()
})

it('reads a fresh alternate issuer listed after the Cursor session', async () => {
  writeAuth({
    'cursor::session': cursorSession,
    'https://sso.example.test::client': { key: 'sso-token', expires_at: expiry(86_400_000) }
  })
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify({ creditUsagePercent: 25 }), { status: 200 })
  )

  const result = await fetchGrokRateLimits()

  expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer sso-token')
  expect(result.weekly?.usedPercent).toBe(25)
})

it('keeps the expired-sign-in guidance when an xAI entry sits beside the Cursor session and CLI usage is unavailable', async () => {
  writeAuth({
    'https://auth.x.ai::client': { key: 'xai-token', expires_at: expiry(-60_000) },
    'cursor::session': cursorSession
  })

  const result = await fetchGrokRateLimits(noCli)

  expect(fetchMock).not.toHaveBeenCalled()
  expect(result.status).toBe('error')
  expect(result.usageMetadata?.failureKind).toBe('delegated-refresh-required')
})

const GROK_HELP_WITH_MODELS = `${GROK_HELP_WITH_USAGE_AND_SESSIONS}  models    List available models
`

it.each([
  ['models', GROK_HELP_WITH_MODELS, ['models']],
  ['sessions list', GROK_HELP_WITH_USAGE_AND_SESSIONS, ['sessions', 'list']]
])(
  'silently refreshes an expired xAI session via grok %s depending on help capabilities (#36679)',
  async (_label, help, expectedArgs) => {
    writeAuth({
      'https://auth.x.ai::client': { key: 'expired-xai', expires_at: expiry(-60_000) }
    })
    const events: string[] = []
    const spawned: (readonly string[] | undefined)[] = []
    const runCommand = vi.fn(async ({ args }: { args?: readonly string[] }) => {
      if (args?.[0] === '--help') {
        return {
          code: 0,
          signal: null,
          stdout: help,
          stderr: '',
          timedOut: false
        }
      }
      spawned.push(args)
      writeAuth({
        'https://auth.x.ai::client': { key: 'fresh-xai', expires_at: expiry(3_600_000) }
      })
      events.push('cli-refreshed')
      return { code: 0, signal: null, stdout: '', stderr: '', timedOut: false }
    })
    fetchMock.mockImplementationOnce(async () => {
      events.push('billing')
      return new Response(
        JSON.stringify({ creditUsagePercent: 48, subscriptionTier: 'SUPERGROK' }),
        {
          status: 200
        }
      )
    })

    const result = await fetchGrokRateLimits({
      resolveEnvironment: async () => ({}),
      resolveCommand: async () => '/usr/local/bin/grok',
      resolveCwd: () => grokHome,
      runCommand,
      onBeforeAuthReread: async () => {
        events.push('baseline')
      }
    })

    expect(spawned).toEqual([expectedArgs])
    expect(events).toEqual(['cli-refreshed', 'baseline', 'billing'])
    expect(result.status).toBe('ok')
    expect(result.weekly?.usedPercent).toBe(48)
  }
)

it('does not synthesize 0% weekly usage for free Grok accounts while preserving paid omitted 0% (#42145)', async () => {
  writeAuth({
    'https://auth.x.ai::client': { key: 'free-xai', expires_at: expiry(3_600_000) }
  })
  const basePeriod = {
    currentPeriod: {
      type: 'USAGE_PERIOD_TYPE_WEEKLY',
      start: '2026-12-01T00:00:00Z',
      end: '2026-12-08T00:00:00Z'
    },
    billingPeriodStart: '2026-12-01T00:00:00Z',
    billingPeriodEnd: '2026-12-08T00:00:00Z',
    onDemandCap: { val: '0' },
    used: { val: '0' }
  }
  fetchMock
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ ...basePeriod, subscriptionTier: 'SUBSCRIPTION_TIER_FREE' }), {
        status: 200
      })
    )
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ ...basePeriod, subscriptionTier: 'SUBSCRIPTION_TIER_FREE' }), {
        status: 200
      })
    )

  const freeResult = await fetchGrokRateLimits(noCli)
  expect(freeResult.status).toBe('unavailable')
  expect(freeResult.weekly).toBeNull()

  // Credits view omitting subscriptionTier must still consult the default view before synthesizing 0%.
  fetchMock
    .mockResolvedValueOnce(new Response(JSON.stringify(basePeriod), { status: 200 }))
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ ...basePeriod, subscriptionTier: 'SUBSCRIPTION_TIER_FREE' }), {
        status: 200
      })
    )
  const freeDefaultTierResult = await fetchGrokRateLimits(noCli)
  expect(freeDefaultTierResult.status).toBe('unavailable')
  expect(freeDefaultTierResult.weekly).toBeNull()

  fetchMock
    .mockResolvedValueOnce(new Response(JSON.stringify(basePeriod), { status: 200 }))
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({ ...basePeriod, subscriptionTier: 'SUBSCRIPTION_TIER_SUPERGROK' }),
        {
          status: 200
        }
      )
    )
  const paidResult = await fetchGrokRateLimits(noCli)
  expect(paidResult.status).toBe('ok')
  expect(paidResult.weekly?.usedPercent).toBe(0)
  expect(paidResult.usageMetadata?.authProvenance).toContain('SUBSCRIPTION_TIER_SUPERGROK')
})

const GROK_PLAN_UNSUPPORTED_STDERR =
  "Error: `grok usage` can't show your plan's usage here yet. Run /usage inside grok instead."

it('falls through to xAI session refresh when grok usage --json rejects the plan (#73598)', async () => {
  writeAuth({
    'https://auth.x.ai::client': { key: 'expired-xai', expires_at: expiry(-60_000) },
    'cursor::session': cursorSession
  })
  let usageResponse = {
    code: 1,
    signal: null,
    stdout: '',
    stderr: GROK_PLAN_UNSUPPORTED_STDERR,
    timedOut: false
  }
  const runCommand = vi.fn(async ({ args }: { args?: readonly string[] }) => {
    if (args?.[0] === '--help') {
      return {
        code: 0,
        signal: null,
        stdout: GROK_HELP_WITH_USAGE_AND_SESSIONS,
        stderr: '',
        timedOut: false
      }
    }
    if (args?.[0] === 'usage') {
      return usageResponse
    }
    writeAuth({
      'https://auth.x.ai::client': { key: 'fresh-xai', expires_at: expiry(3_600_000) },
      'cursor::session': cursorSession
    })
    return { code: 0, signal: null, stdout: '', stderr: '', timedOut: false }
  })
  fetchMock.mockResolvedValueOnce(
    new Response(JSON.stringify({ creditUsagePercent: 31, subscriptionTier: 'SUPERGROK' }), {
      status: 200
    })
  )

  const cliOptions = {
    resolveEnvironment: async () => ({}),
    resolveCommand: async () => '/usr/local/bin/grok',
    resolveCwd: () => grokHome,
    runCommand
  }
  const result = await fetchGrokRateLimits(cliOptions)

  expect(result.status).toBe('ok')
  expect(result.weekly?.usedPercent).toBe(31)
  expect(result.usageMetadata?.source).toBe('oauth')

  writeAuth({ 'cursor::session': { ...cursorSession, email: 'Alice@Example.Test' } })
  usageResponse = {
    code: 0,
    signal: null,
    stdout: JSON.stringify({
      status: 'ok',
      plan: 'Premium',
      period: 'weekly',
      usedPercent: 12,
      resetsAt: '2026-12-06T14:10:02Z'
    }),
    stderr: '',
    timedOut: false
  }

  const cursorResult = await fetchGrokRateLimits(cliOptions)
  expect(cursorResult.status).toBe('ok')
  expect(cursorResult.weekly?.usedPercent).toBe(12)
  expect(cursorResult.usageMetadata?.source).toBe('cli')
  expect(cursorResult.usageMetadata?.attemptedAccount).toEqual({
    accountId: 'alice@example.test',
    runtime: 'host',
    wslDistro: null
  })
})

it('reports cursor-only sign-in as unavailable with session identity when grok usage --json rejects the plan (#73598)', async () => {
  writeAuth({ 'cursor::session': { ...cursorSession, email: 'Alice@Example.Test' } })
  const runCommand = vi.fn(async ({ args }: { args?: readonly string[] }) =>
    args?.[0] === '--help'
      ? {
          code: 0,
          signal: null,
          stdout: GROK_HELP_WITH_USAGE_AND_SESSIONS,
          stderr: '',
          timedOut: false
        }
      : {
          code: 1,
          signal: null,
          stdout: '',
          stderr: GROK_PLAN_UNSUPPORTED_STDERR,
          timedOut: false
        }
  )
  const cliOptions = {
    resolveEnvironment: async () => ({}),
    resolveCommand: async () => '/usr/local/bin/grok',
    resolveCwd: () => grokHome,
    runCommand
  }

  const identified = await fetchGrokRateLimits(cliOptions)
  expect(fetchMock).not.toHaveBeenCalled()
  expect(identified.status).toBe('unavailable')
  expect(identified.usageMetadata?.unsupportedUsage).toBe(true)
  expect(identified.usageMetadata?.source).toBe('cli')
  expect(identified.usageMetadata?.failureKind).toBe('usage-unavailable')
  expect(identified.usageMetadata?.attemptedAccount).toEqual({
    accountId: 'alice@example.test',
    runtime: 'host',
    wslDistro: null
  })

  writeAuth({ 'cursor::session': cursorSession })
  const anonymous = await fetchGrokRateLimits(cliOptions)
  expect(anonymous.status).toBe('unavailable')
  expect(anonymous.usageMetadata?.attemptedAccount).toBeUndefined()
})

it('preserves an unstamped plan rejection when mixed expired xAI + fresh Cursor refresh fails (#73964)', async () => {
  writeAuth({
    'https://auth.x.ai::client': {
      key: 'expired-xai',
      email: 'xai@example.test',
      expires_at: expiry(-60_000)
    },
    'cursor::session': { ...cursorSession, email: 'cursor@example.test' }
  })
  const runCommand = vi.fn(async ({ args }: { args?: readonly string[] }) => {
    if (args?.[0] === '--help') {
      return {
        code: 0,
        signal: null,
        stdout: GROK_HELP_WITH_USAGE_AND_SESSIONS,
        stderr: '',
        timedOut: false
      }
    }
    if (args?.[0] === 'usage') {
      return {
        code: 1,
        signal: null,
        stdout: '',
        stderr: GROK_PLAN_UNSUPPORTED_STDERR,
        timedOut: false
      }
    }
    return { code: 1, signal: null, stdout: '', stderr: '', timedOut: false }
  })

  const result = await fetchGrokRateLimits({
    resolveEnvironment: async () => ({}),
    resolveCommand: async () => '/usr/local/bin/grok',
    resolveCwd: () => grokHome,
    runCommand
  })

  expect(fetchMock).not.toHaveBeenCalled()
  expect(runCommand.mock.calls.some(([call]) => call.args?.[0] === 'sessions')).toBe(true)
  expect(result.status).toBe('unavailable')
  expect(result.error).toBe('Grok usage is not available yet for Grok Build 2.0 sign-ins')
  expect(result.usageMetadata).toEqual({
    unsupportedUsage: true,
    source: 'cli',
    failureKind: 'usage-unavailable'
  })
})

it('tries xAI refresh after a CLI usage timeout and preserves the CLI timeout error if unrefreshed (#73598)', async () => {
  writeAuth({
    'https://auth.x.ai::client': { key: 'expired-xai-1', expires_at: expiry(-60_000) },
    'cursor::session': cursorSession
  })
  const refreshRun = vi.fn(async ({ args }: { args?: readonly string[] }) => {
    if (args?.[0] === '--help') {
      return {
        code: 0,
        signal: null,
        stdout: GROK_HELP_WITH_USAGE_AND_SESSIONS,
        stderr: '',
        timedOut: false
      }
    }
    if (args?.[0] === 'usage') {
      return { code: null, signal: 'SIGTERM' as const, stdout: '', stderr: '', timedOut: true }
    }
    writeAuth({
      'https://auth.x.ai::client': { key: 'fresh-xai', expires_at: expiry(3_600_000) },
      'cursor::session': cursorSession
    })
    return { code: 0, signal: null, stdout: '', stderr: '', timedOut: false }
  })
  fetchMock.mockResolvedValueOnce(
    new Response(JSON.stringify({ creditUsagePercent: 22, subscriptionTier: 'SUPERGROK' }), {
      status: 200
    })
  )

  const refreshedResult = await fetchGrokRateLimits({
    resolveEnvironment: async () => ({}),
    resolveCommand: async () => '/usr/local/bin/grok',
    resolveCwd: () => grokHome,
    runCommand: refreshRun
  })
  expect(refreshedResult.status).toBe('ok')
  expect(refreshedResult.weekly?.usedPercent).toBe(22)
  expect(refreshedResult.usageMetadata?.source).toBe('oauth')

  resetGrokCliUsageCachesForTests()
  writeAuth({
    'https://auth.x.ai::client': { key: 'expired-xai-2', expires_at: expiry(-60_000) },
    'cursor::session': cursorSession
  })
  const failedRefreshRun = vi.fn(async ({ args }: { args?: readonly string[] }) => {
    if (args?.[0] === '--help') {
      return {
        code: 0,
        signal: null,
        stdout: GROK_HELP_WITH_USAGE_AND_SESSIONS,
        stderr: '',
        timedOut: false
      }
    }
    if (args?.[0] === 'usage') {
      return { code: null, signal: 'SIGTERM' as const, stdout: '', stderr: '', timedOut: true }
    }
    return { code: 1, signal: null, stdout: '', stderr: '', timedOut: false }
  })

  const timeoutResult = await fetchGrokRateLimits({
    resolveEnvironment: async () => ({}),
    resolveCommand: async () => '/usr/local/bin/grok',
    resolveCwd: () => grokHome,
    runCommand: failedRefreshRun
  })
  expect(timeoutResult.status).toBe('error')
  expect(timeoutResult.usageMetadata?.source).toBe('cli')
  expect(timeoutResult.usageMetadata?.failureKind).toBeUndefined()
  expect(timeoutResult.error).toBe('Grok usage request timed out')
})

it('returns cancelled immediately without running grok sessions list when aborted during CLI usage (#73598)', async () => {
  writeAuth({
    'https://auth.x.ai::client': { key: 'expired-xai', expires_at: expiry(-60_000) },
    'cursor::session': cursorSession
  })
  const controller = new AbortController()
  const runCommand = vi.fn(async ({ args }: { args?: readonly string[] }) => {
    if (args?.[0] === '--help') {
      return {
        code: 0,
        signal: null,
        stdout: GROK_HELP_WITH_USAGE_AND_SESSIONS,
        stderr: '',
        timedOut: false
      }
    }
    controller.abort()
    return { code: null, signal: 'SIGTERM' as const, stdout: '', stderr: '', timedOut: true }
  })

  const result = await fetchGrokRateLimits({
    signal: controller.signal,
    resolveEnvironment: async () => ({}),
    resolveCommand: async () => '/usr/local/bin/grok',
    resolveCwd: () => grokHome,
    runCommand
  })

  expect(result.status).toBe('error')
  expect(result.usageMetadata?.source).toBe('cli')
  expect(result.error).toBe('Grok usage refresh was cancelled.')
  expect(runCommand.mock.calls.some(([call]) => call.args?.[0] === 'sessions')).toBe(false)
})

const weekStart = '2026-12-23T15:17:12.170144+00:00'
const weekEnd = '2026-12-30T15:17:12.170144+00:00'
const bareWeek = {
  currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', start: weekStart, end: weekEnd },
  billingPeriodStart: weekStart,
  billingPeriodEnd: weekEnd
}
const resetWeek = {
  ...bareWeek,
  onDemandCap: { val: 0 },
  onDemandUsed: { val: 0 },
  isUnifiedBillingUser: true,
  prepaidBalance: { val: 0 }
}
const month = {
  monthlyLimit: { val: 0 },
  used: { val: 5 },
  onDemandCap: { val: 0 },
  billingPeriodStart: '2026-12-01T00:00:00+00:00',
  billingPeriodEnd: '2027-01-01T00:00:00+00:00'
}
const expiredSessionAtMs = 0
const freshSessionAtMs = Date.UTC(2100, 0, 1)

function fetchWithBilling(credits: object, defaultView: object) {
  fetchMock.mockImplementation(async (url: string) =>
    Response.json({ config: url.endsWith('?format=credits') ? credits : defaultView })
  )
  return fetchGrokRateLimits({
    authReadResult: {
      status: 'ok',
      session: {
        accessToken: 'token',
        userId: null,
        email: null,
        teamId: null,
        expiresAtMs: null,
        oidcClientId: null
      }
    }
  })
}

function grokSession(email: string | null, userId: string | null, expiresAtMs: number | null) {
  return {
    accessToken: 'token',
    userId,
    email,
    teamId: null,
    expiresAtMs,
    oidcClientId: null
  }
}

it('reports weekly 0% after a reset when the only spend is from the older monthly period (#79194)', async () => {
  const result = await fetchWithBilling(resetWeek, month)

  expect(result.status).toBe('ok')
  expect(result.weekly?.usedPercent).toBe(0)
  expect(result.weekly?.resetsAt).toBe(Date.UTC(2026, 11, 30, 15, 17, 12, 170))
})

it.each([
  ['a positive credits cap (#15740)', { ...resetWeek, onDemandCap: { val: 100 } }, month],
  ['a positive default cap', bareWeek, { ...month, onDemandCap: { val: 100 } }],
  [
    'a positive default cap with zero spend',
    bareWeek,
    { ...month, onDemandCap: { val: 100 }, used: { val: 0 } }
  ],
  ['no cap in either view', bareWeek, { ...month, onDemandCap: undefined }],
  [
    'views that contradict each other (#44422)',
    { ...resetWeek, used: { val: 0 } },
    { ...month, used: { val: 37.5 } }
  ],
  [
    'a monthly period that began this week',
    resetWeek,
    { ...month, billingPeriodStart: '2026-12-24T00:00:00+00:00' }
  ],
  ['an undated default view', resetWeek, { ...month, billingPeriodStart: undefined }]
])('keeps unknown usage unavailable with %s', async (_case, credits, defaultView) => {
  const result = await fetchWithBilling(credits, defaultView)

  expect(result.status).toBe('unavailable')
  expect(result.weekly).toBeNull()
})

const rereadCursorIdentities: [string | null, string | null, string | undefined][] = [
  ['cursor-user', null, 'cursor-user'],
  [null, null, undefined]
]

it.each(rereadCursorIdentities)(
  'reports the reread Cursor login identity %s without sending its token to billing',
  async (userId, email, expectedIdentity) => {
    fetchMock.mockClear()
    rereadMocks.refreshGrokCliSession = vi.fn(async () => true)
    rereadMocks.readGrokAuthSessionAsync = vi.fn().mockResolvedValue({
      status: 'ok',
      session: grokSession(email, userId, freshSessionAtMs),
      cursorIssued: true
    })

    const result = await fetchGrokRateLimits({
      authReadResult: {
        status: 'ok',
        session: grokSession('a@example.com', null, expiredSessionAtMs)
      },
      onBeforeAuthReread: async () => {}
    })

    expect(result.usageMetadata?.loginIdentity).toBe(expectedIdentity)
    expect(result.usageMetadata?.failureKind).toBe('delegated-refresh-required')
    expect(fetchMock).not.toHaveBeenCalled()
  }
)

it('returns unavailable when the reread finds Grok auth missing', async () => {
  fetchMock.mockClear()
  rereadMocks.refreshGrokCliSession = vi.fn(async () => true)
  rereadMocks.readGrokAuthSessionAsync = vi.fn().mockResolvedValue({ status: 'missing' })

  const result = await fetchGrokRateLimits({
    authReadResult: {
      status: 'ok',
      session: grokSession('a@example.com', null, expiredSessionAtMs)
    },
    onBeforeAuthReread: async () => {}
  })

  expect(result).toMatchObject({
    status: 'unavailable',
    error: 'Not signed in to Grok — run grok login'
  })
  expect(fetchMock).not.toHaveBeenCalled()
})
