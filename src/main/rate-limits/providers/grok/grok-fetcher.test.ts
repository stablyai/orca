import { expect, it, vi } from 'vitest'
import { applyStalePolicy } from '../../service/service-result-policy'
import type * as GrokCliUsageModule from './grok-cli-usage'
import type * as GrokAuthModule from './grok-auth'
import { fetchGrokRateLimits } from './grok-fetcher'

const fetchMock = vi.hoisted(() => vi.fn())
const rereadMocks = vi.hoisted(() => ({
  refreshGrokCliSession: vi.fn(async () => true),
  readGrokAuthSessionAsync: vi.fn()
}))

vi.mock('../../../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: fetchMock })
}))
vi.mock('./grok-cli-usage', async (importOriginal) => {
  const actual = await importOriginal<typeof GrokCliUsageModule>()
  return { ...actual, refreshGrokCliSession: rereadMocks.refreshGrokCliSession }
})
vi.mock('./grok-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof GrokAuthModule>()
  return { ...actual, readGrokAuthSessionAsync: rereadMocks.readGrokAuthSessionAsync }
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
    rereadMocks.refreshGrokCliSession.mockClear()
    rereadMocks.readGrokAuthSessionAsync.mockResolvedValue({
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
  rereadMocks.refreshGrokCliSession.mockClear()
  rereadMocks.readGrokAuthSessionAsync.mockResolvedValue({ status: 'missing' })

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

it('recovers a mixed Grok plan refusal using only the rotated xAI login (#83090)', async () => {
  rereadMocks.readGrokAuthSessionAsync.mockResolvedValueOnce({
    status: 'ok',
    session: { ...grokSession(null, 'B', freshSessionAtMs), accessToken: 'rotated' }
  })
  fetchMock.mockImplementationOnce(async (_url, { headers }) =>
    headers.Authorization === 'Bearer rotated'
      ? Response.json({ creditUsagePercent: 22 })
      : new Response(null, { status: 401 })
  )
  const reading = await fetchGrokRateLimits({ authReadResult: mixed, ...grokCli(refusal) })
  expect(reading).toMatchObject({
    status: 'ok',
    weekly: { usedPercent: 22 },
    usageMetadata: { loginIdentity: 'B' }
  })
})

it('keeps only unreset usage of the confirmed login after a mixed Grok plan refusal', async () => {
  rereadMocks.readGrokAuthSessionAsync.mockResolvedValueOnce(mixed)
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

  rereadMocks.readGrokAuthSessionAsync.mockResolvedValueOnce({
    status: 'ok',
    session: grokSession(null, null, freshSessionAtMs)
  })
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }))
  const anonymous = await fetchGrokRateLimits({ authReadResult: mixed, ...grokCli(refusal) })
  expect(applyStalePolicy(anonymous, previous).weekly).toBeNull()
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

  rereadMocks.readGrokAuthSessionAsync.mockResolvedValueOnce(authReadResult)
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
