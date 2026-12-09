import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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

type DashboardReply = { status: number; body: unknown }

function mockCursorDashboard(overrides: Record<string, DashboardReply> = {}): void {
  const weekReset = NOW + 3 * 86_400_000
  const responses: Record<string, unknown> = {
    GetCurrentPeriodUsage: {
      billingCycleStart: String(NOW - 10 * 86_400_000),
      billingCycleEnd: String(NOW + 20 * 86_400_000),
      planUsage: { includedSpend: 522, limit: 2000, totalPercentUsed: 26.11 }
    },
    GetPlanInfo: {
      planInfo: {
        planName: 'Premium',
        includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_WEEKLY',
        includedUsageResetsAt: String(weekReset)
      }
    }
  }
  fetchMock.mockImplementation(async (url: string) => {
    const method = url.slice(url.lastIndexOf('/') + 1)
    const reply = overrides[method] ?? { status: 200, body: responses[method] }
    return new Response(JSON.stringify(reply.body), { status: reply.status })
  })
}

it('reads Grok Build 2.0 usage from the Cursor plan week, not the monthly billing cycle', async () => {
  writeAuth({ 'cursor::session': { ...cursorSession, selected_cursor_team_id: 42 } })
  mockCursorDashboard()

  const result = await fetchGrokRateLimits()

  for (const [url, init] of fetchMock.mock.calls) {
    expect(url).toMatch(/^https:\/\/api2\.cursor\.sh\/aiserver\.v1\.DashboardService\//)
    expect(init.headers).toMatchObject({
      Authorization: 'Bearer cursor-token',
      'x-cursor-team-id': '42'
    })
  }
  expect(result.status).toBe('ok')
  expect(result.monthly).toBeUndefined()
  expect(result.weekly).toMatchObject({
    usedPercent: 26.11,
    windowMinutes: 10_080,
    resetsAt: NOW + 3 * 86_400_000
  })
  expect(result.usageMetadata?.authProvenance).toBe('Grok account (Premium)')
})

it.each([
  ['an HTTP error', { status: 500, body: {} }],
  ['an unreadable body', { status: 200, body: null }]
])('reports GetPlanInfo %s instead of relabelling a weekly plan as monthly', async (_, reply) => {
  writeAuth({ 'cursor::session': cursorSession })
  mockCursorDashboard({ GetPlanInfo: reply })

  const result = await fetchGrokRateLimits()

  expect(result.status).toBe('error')
  expect(result.weekly).toBeNull()
  expect(result.monthly).toBeUndefined()
})

it.each([
  ['an unreadable body', { status: 200, body: null }, 'parse'],
  ['HTTP 429', { status: 429, body: {} }, 'rate-limited']
])(
  'classifies GetCurrentPeriodUsage %s so the stale policy keeps the last window',
  async (_, reply, kind) => {
    writeAuth({ 'cursor::session': cursorSession })
    mockCursorDashboard({ GetCurrentPeriodUsage: reply })

    const result = await fetchGrokRateLimits()

    expect(result.status).toBe('error')
    expect(result.usageMetadata?.failureKind).toBe(kind)
  }
)

it('reads a fresh alternate issuer listed after an expired one and the Cursor session', async () => {
  writeAuth({
    'https://old.example.test::client': { key: 'old-token', expires_at: expiry(-60_000) },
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

it('prefers a valid Cursor session over an expired xAI entry Grok 2.0 no longer refreshes', async () => {
  writeAuth({
    'https://auth.x.ai::client': { key: 'xai-token', expires_at: expiry(-60_000) },
    'cursor::session': cursorSession
  })
  mockCursorDashboard()

  const result = await fetchGrokRateLimits()

  expect(result.weekly?.usedPercent).toBe(26.11)
})
