import { expect, it, vi } from 'vitest'
import { planActiveWindowRefresh } from '../../service/service-poll-scheduler'
import { applyStalePolicy } from '../../service/service-result-policy'
import { fetchGrokRateLimits } from './grok-fetcher'

const fetchMock = vi.hoisted(() => vi.fn())

vi.mock('../../../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: fetchMock })
}))

it('clears stale quota on plan refusal and isolates retries', async ({ onTestFinished }) => {
  const now = Date.UTC(2026, 11, 28)
  vi.useFakeTimers({ now, toFake: ['Date'] })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const session = {
    accessToken: 'expired',
    userId: null,
    email: null,
    teamId: null,
    expiresAtMs: now - 1,
    oidcClientId: null
  }
  const previous = {
    provider: 'grok' as const,
    status: 'ok' as const,
    session: null,
    weekly: {
      usedPercent: 64,
      windowMinutes: 10080,
      resetsAt: now + 3600000,
      resetDescription: null
    },
    updatedAt: now - 60000,
    error: null,
    usageMetadata: { authProvenance: 'Earlier login' }
  }
  const settle = async (stderr: string) => {
    const fresh = await fetchGrokRateLimits({
      authReadResult: {
        status: 'ok',
        session,
        freshCursorSession: { ...session, accessToken: 'alternate', expiresAtMs: now + 3600000 }
      },
      resolveCommand: async () => 'grok',
      resolveEnvironment: async () => ({}),
      resolveCwd: () => process.cwd(),
      runCommand: async ({ args }) => {
        const help = args?.[0] === '--help'
        return {
          code: help ? 0 : 1,
          signal: null,
          timedOut: false,
          stdout: help ? 'Commands:\n  usage' : '',
          stderr: help ? '' : stderr
        }
      }
    })
    return applyStalePolicy(fresh, previous)
  }

  const refused = await settle(
    "Error: `grok usage` can't show your plan's usage here yet. Run /usage inside grok instead."
  )
  expect(refused.status).toBe('error')
  expect(refused.weekly).toBeNull()
  expect(refused.updatedAt).toBeGreaterThan(previous.updatedAt)
  expect(refused.usageMetadata).toEqual({ source: 'cli', failureKind: 'usage-unavailable' })
  const transient = await settle('Service temporarily unavailable')
  expect(transient.weekly?.usedPercent).toBe(64)
  expect(transient.usageMetadata?.authProvenance).toBe('Earlier login')

  const plan = (due: boolean) =>
    planActiveWindowRefresh({
      now: refused.updatedAt + 360000,
      activeProviders: [
        { provider: 'grok', limits: refused },
        {
          provider: 'kimi',
          limits: { ...previous, provider: 'kimi', updatedAt: refused.updatedAt + 300000 }
        }
      ],
      codexGateIsRecent: () => false,
      isAntigravityLaneBusy: false,
      shouldSkipAutomatedFetch: () => false,
      providerCheckedAt: (_, limits) => limits.updatedAt,
      isRetryAfterActive: () => false,
      failureRetryDue: () => due
    })
  expect(plan(false)).toEqual({ kind: 'none' })
  expect(plan(true)).toEqual({ kind: 'providers', providers: ['grok'] })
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
