import { expect, it, onTestFinished, vi } from 'vitest'
import { applyStalePolicy } from '../../service/service-result-policy'
import type * as GrokCliUsageModule from './grok-cli-usage'
import { fetchGrokRateLimits } from './grok-fetcher'

const fetchMock = vi.hoisted(() => vi.fn())
vi.mock('../../../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: fetchMock })
}))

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

const budgetMonth = { ...month, monthlyLimit: { val: 100 } }

it.each([
  ['an unspent', 0],
  ['a partly spent older', 25]
])('reports a confirmed zero week beside %s monthly budget (#100929)', async (_case, used) => {
  const result = await fetchWithBilling(resetWeek, { ...budgetMonth, used: { val: used } })

  expect(result.status).toBe('ok')
  expect(result.weekly?.usedPercent).toBe(0)
  expect(result.weekly?.resetsAt).toBe(Date.UTC(2026, 11, 30, 15, 17, 12, 170))
  expect(result.monthly?.usedPercent).toBe(used)
  expect(result.monthly?.resetsAt).toBe(Date.UTC(2027, 0, 1))
})

it.each([
  [
    'the period is monthly',
    {
      ...resetWeek,
      currentPeriod: { ...bareWeek.currentPeriod, type: 'USAGE_PERIOD_TYPE_MONTHLY' }
    },
    budgetMonth
  ],
  [
    'the weekly period does not match the billing bounds (#9219)',
    { ...resetWeek, billingPeriodStart: undefined, billingPeriodEnd: undefined },
    budgetMonth
  ],
  [
    'an on-demand cap hides weekly usage (#15740)',
    { ...resetWeek, onDemandCap: { val: 100 } },
    budgetMonth
  ],
  [
    'the budget was spent this week',
    resetWeek,
    { ...budgetMonth, billingPeriodStart: '2026-12-24T00:00:00+00:00' }
  ],
  ['the plan is free (#42145)', resetWeek, { ...budgetMonth, subscriptionTier: 'free' }]
])('shows only the monthly budget when %s', async (_case, credits, defaultView) => {
  const result = await fetchWithBilling(credits, defaultView)

  expect(result.status).toBe('ok')
  expect(result.weekly).toBeNull()
  expect(result.monthly?.usedPercent).toBe(5)
})

const cursor = grokSession(null, 'cursor', freshSessionAtMs)
const mixed = {
  status: 'ok' as const,
  session: grokSession(null, 'B', expiredSessionAtMs),
  freshCursorSession: cursor
}

function grokCli(stderr: string, stdout = '', code = 1): GrokCliUsageModule.GrokCliCommandOptions {
  return {
    resolveCommand: async () => 'grok',
    resolveEnvironment: async () => ({}),
    resolveCwd: () => process.cwd(),
    runCommand: async ({ args }) => ({
      signal: null,
      timedOut: false,
      ...(args?.[0] === '--help'
        ? { code: 0, stdout: 'Commands:\n  usage\n  models\n', stderr: '' }
        : { code, stdout, stderr })
    })
  }
}

const refusal = "Error: `grok usage` can't show your plan's usage here yet."

it.each([
  ['xAI alone', undefined, []],
  ['xAI alongside a legacy CLI login', cursor, ['--help']]
] as const)(
  'leaves expired %s signed in for Grok to refresh',
  async (name, freshCursorSession, expected) => {
    const commands: string[] = []
    const failure = await fetchGrokRateLimits({
      ...grokCli(''),
      authReadResult: {
        status: 'ok',
        session: { ...mixed.session, accessToken: name },
        freshCursorSession
      },
      runCommand: async ({ args }) => {
        commands.push(args?.join(' ') ?? '')
        return {
          code: 0,
          signal: null,
          timedOut: false,
          stdout: 'Commands:\n  models\n  sessions\n',
          stderr: ''
        }
      }
    })
    expect(commands).toEqual(expected)
    expect(failure.usageMetadata).toMatchObject({
      failureKind: 'delegated-refresh-required',
      loginIdentity: 'B'
    })
  }
)

it('keeps only unreset usage of the confirmed login after a mixed Grok plan refusal (#83090)', async () => {
  const failure = await fetchGrokRateLimits({
    authReadResult: mixed,
    ...grokCli('', 'can’t show your \x1b[31mplan’s\x1b[0m usage here yet')
  })
  const previous = {
    ...failure,
    status: 'ok' as const,
    weekly: {
      usedPercent: 64,
      windowMinutes: 10080,
      resetsAt: freshSessionAtMs,
      resetDescription: null
    },
    usageMetadata: { loginIdentity: 'B' }
  }
  expect(
    applyStalePolicy(failure, { ...previous, usageMetadata: { loginIdentity: 'A' } }).weekly
  ).toBeNull()
  expect(applyStalePolicy(failure, { ...previous, usageMetadata: {} }).weekly).toBeNull()
  expect(applyStalePolicy(failure, previous).weekly?.usedPercent).toBe(64)
  expect(
    applyStalePolicy(failure, { ...previous, weekly: { ...previous.weekly, resetsAt: 1 } }).weekly
  ).toBeNull()
  expect(failure.usageMetadata?.failureKind).toBe('delegated-refresh-required')
})

// Grok 2.0.31 renews and rewrites a Cursor login inside `usage --json` once 5 minutes or less are left.
it.each([
  ['expired', 0],
  ['about to be renewed by Grok', Date.UTC(2030, 0, 1, 0, 9)],
  ['undated', null]
])('never runs Grok on a Cursor login that is %s', async (_case, expiresAtMs) => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2030, 0, 1) })
  onTestFinished(() => void vi.useRealTimers())
  const runCommand = vi.fn()
  const reading = await fetchGrokRateLimits({
    ...grokCli(''),
    authReadResult: {
      status: 'ok',
      session: grokSession(null, 'C', expiresAtMs),
      cursorIssued: true
    },
    runCommand
  })
  expect(runCommand).not.toHaveBeenCalled()
  expect(reading.usageMetadata).toMatchObject({
    failureKind: 'delegated-refresh-required',
    loginIdentity: 'C'
  })
})

it('drops Cursor usage when xAI has the same email but neither login has a user ID', async () => {
  const email = 'shared@example.com'
  const authReadResult = {
    status: 'ok' as const,
    session: grokSession(email, null, expiredSessionAtMs),
    freshCursorSession: grokSession(email, null, freshSessionAtMs)
  }
  const reading = await fetchGrokRateLimits({
    authReadResult,
    ...grokCli('', '{"status":"ok","usedPercent":64}', 0)
  })
  const previous = applyStalePolicy(reading, null)
  expect(previous.weekly?.usedPercent).toBe(64)

  const failure = await fetchGrokRateLimits({ authReadResult, ...grokCli(refusal) })
  expect(applyStalePolicy(failure, previous).weekly).toBeNull()
})

it('treats a Cursor-only Grok plan refusal as unavailable for that login', async () => {
  const authReadResult = { status: 'ok' as const, session: cursor, cursorIssued: true as const }
  const refused = await fetchGrokRateLimits({ authReadResult, ...grokCli(refusal) })
  expect(refused).toMatchObject({
    status: 'unavailable',
    usageMetadata: { unsupportedUsage: true }
  })
  const next = await fetchGrokRateLimits({
    authReadResult,
    ...grokCli('', '{"status":"ok","usedPercent":32}', 0)
  })
  expect(next.weekly?.usedPercent).toBe(32)
})

it('shows only the monthly limit for a Grok Build 2.0 login that reports a monthly period', async () => {
  const stdout =
    '{"status":"ok","period":"monthly","usedPercent":32,"resetsAt":"2100-02-01T00:00:00Z"}'
  const reading = await fetchGrokRateLimits({
    authReadResult: { status: 'ok', session: cursor, cursorIssued: true },
    ...grokCli('', stdout, 0)
  })
  expect(reading).toMatchObject({
    status: 'ok',
    weekly: null,
    monthly: { usedPercent: 32, windowMinutes: 43_200, resetsAt: Date.UTC(2100, 1, 1) },
    usageMetadata: { source: 'cli' }
  })
})
