import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { formatRateLimitUserFacingError } from '../../../../shared/agent-usage/status-copy/rate-limit-user-facing-error'
import { resetGrokCliUsageCachesForTests } from './grok-cli-usage'
import { fetchGrokRateLimits } from './grok-fetcher'

const fetchMock = vi.hoisted(() => vi.fn())

vi.mock('../../../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: fetchMock })
}))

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

it('reads valid usage from a slow Grok CLI subprocess', async () => {
  writeAuth({ 'cursor::session': cursorSession })
  const started = Promise.withResolvers<void>()
  const abort = new AbortController()
  const usageJson = JSON.stringify({ status: 'ok', period: 'weekly', usedPercent: 26.11 })
  const result = fetchGrokRateLimits({
    signal: abort.signal,
    resolveEnvironment: async () => ({}),
    resolveCommand: async () => process.execPath,
    resolveCwd: () => grokHome,
    runCommand: async (spec) => {
      if (spec.args?.[0] === '--help') {
        return runProcess({
          ...spec,
          args: ['-e', `console.log(${JSON.stringify(GROK_HELP_WITH_USAGE_AND_SESSIONS)})`]
        })
      }
      vi.useRealTimers()
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
      vi.setSystemTime(NOW)
      const response = runProcess({
        ...spec,
        args: [
          '-e',
          `const timer = setInterval(() => {
            if (require('node:fs').existsSync('usage-ready')) {
              clearInterval(timer)
              console.log(${JSON.stringify(usageJson)})
            }
          }, 10)`
        ]
      })
      started.resolve()
      return response
    }
  })

  try {
    await Promise.race([started.promise, result])
    await vi.advanceTimersByTimeAsync(10_000)
    writeFileSync(join(grokHome, 'usage-ready'), '')
    expect(await result).toMatchObject({ status: 'ok', weekly: { usedPercent: 26.11 } })
  } finally {
    abort.abort()
  }
})

it.each([
  // A monthly window weeks out names its date, not a weekday that reads as this week.
  ['monthly', new Date(2026, 11, 29, 9), 'Dec 29, 9:00 AM'],
  ['weekly', new Date(2026, 11, 4, 9), 'Fri 9:00 AM']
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

  expect((result.monthly ?? result.weekly)?.resetDescription).toBe(description)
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

it('silently refreshes an expired xAI session via grok sessions list before falling back to expired guidance (#36679)', async () => {
  writeAuth({
    'https://auth.x.ai::client': { key: 'expired-xai', expires_at: expiry(-60_000) }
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
    writeAuth({
      'https://auth.x.ai::client': { key: 'fresh-xai', expires_at: expiry(3_600_000) }
    })
    return { code: 0, signal: null, stdout: '', stderr: '', timedOut: false }
  })
  fetchMock.mockResolvedValueOnce(
    new Response(JSON.stringify({ creditUsagePercent: 48, subscriptionTier: 'SUPERGROK' }), {
      status: 200
    })
  )

  const result = await fetchGrokRateLimits({
    resolveEnvironment: async () => ({}),
    resolveCommand: async () => '/usr/local/bin/grok',
    resolveCwd: () => grokHome,
    runCommand
  })

  expect(result.status).toBe('ok')
  expect(result.weekly?.usedPercent).toBe(48)
})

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
