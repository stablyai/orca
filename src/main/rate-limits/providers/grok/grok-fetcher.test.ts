import { expect, it, vi } from 'vitest'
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
