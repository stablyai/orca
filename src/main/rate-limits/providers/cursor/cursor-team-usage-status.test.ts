import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readCursorProfile } from '../../../foreign-sqlite-readers/readers/cursor-profile'
import SyncDatabase from '../../../sqlite/sync-database'
import { hasKnownProvenanceChange } from '../../service/service-result-policy'
import type { CursorAuthSession } from './cursor-auth'
import { fetchCursorRateLimits, clearCursorTeamUsageCooldowns } from './cursor-fetcher'
import { cursorTeamProvenance } from './cursor-request-session'

// Team-limited accounts published the stale usage-summary pool instead of dashboard v2 (#89159).

const fetchMock = vi.hoisted(() => vi.fn())

vi.mock('../../../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: fetchMock })
}))

const PERIOD_START = '2026-12-01T00:00:00.000Z'
const RESETS_AT = '2027-01-01T00:00:00.000Z'
const NOW_MS = Date.parse('2026-12-15T00:00:00.000Z')
const STALE_USED = 32577
const STALE_LIMIT = 65000
const CURRENT_USED = 47859
const CURRENT_LIMIT = 65000

const teamSummary = {
  membershipType: 'enterprise',
  limitType: 'team',
  isUnlimited: false,
  billingCycleStart: PERIOD_START,
  billingCycleEnd: RESETS_AT,
  individualUsage: {
    plan: { enabled: false, used: 0, limit: 0 },
    overall: { enabled: true, used: STALE_USED, limit: STALE_LIMIT }
  }
}

const teamStatus = {
  availability: 'available',
  monthlyUsage: {
    usedCents: CURRENT_USED,
    limitCents: CURRENT_LIMIT,
    additionalUsageOff: false,
    creditsUsedCents: 1000,
    periodStart: PERIOD_START,
    resetsAt: RESETS_AT
  },
  weeklyIncludedStatus: { status: 'not_applicable', reason: 'enterprise_team' }
}

function session(teamId: string | null): CursorAuthSession {
  return {
    email: null,
    displayName: null,
    membershipType: null,
    subscriptionStatus: null,
    teamId,
    source: 'cli',
    token: { raw: 'test-session', subject: 'auth0|user_test', expiresAtMs: null }
  }
}

function headerRecord(headers: HeadersInit | undefined): Record<string, string> {
  if (!headers || headers instanceof Headers || Array.isArray(headers)) {
    return {}
  }
  return headers
}

function install(
  summary: object,
  status: 'current' | 'unavailable' | 'http-error' | 'throw' = 'current',
  statusBody: object = teamStatus
): { url: string; headers: Record<string, string> }[] {
  const calls: { url: string; headers: Record<string, string> }[] = []
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    calls.push({ url, headers: headerRecord(init?.headers) })
    if (!url.includes('usage-status')) {
      return Response.json(summary)
    }
    if (status === 'throw') {
      throw new Error('offline')
    }
    if (status === 'http-error') {
      return new Response(null, { status: 500 })
    }
    if (status === 'unavailable') {
      return Response.json({ availability: 'unavailable' })
    }
    return Response.json(statusBody)
  })
  return calls
}

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW_MS)
})

afterEach(() => {
  fetchMock.mockReset()
  clearCursorTeamUsageCooldowns()
  vi.restoreAllMocks()
})

it('maps team-limited monthly usage from dashboard v2, not the stale summary (#89159)', async () => {
  const calls = install(teamSummary)

  const result = await fetchCursorRateLimits({
    authReadResult: { status: 'ok', session: session('42') }
  })

  const statusCall = calls.find((call) => call.url.includes('usage-status'))
  expect(statusCall?.url).toBe('https://cursor.com/api/dashboard/v2/usage-status?scope=user')
  expect(statusCall?.headers['x-cursor-dashboard-surface']).toBe('v2')
  expect(statusCall?.headers['x-cursor-team-id']).toBe('42')
  expect(result.status).toBe('ok')
  expect(result.planType).toBe('enterprise')
  expect(result.monthly?.usedPercent).toBe((CURRENT_USED / CURRENT_LIMIT) * 100)
  expect(result.monthly?.usedPercent).not.toBe((STALE_USED / STALE_LIMIT) * 100)
  expect(result.monthly?.windowMinutes).toBe(44640)
  expect(result.monthly?.resetsAt).toBe(1798761600000)
  expect(result.weekly).toBeNull()
})

it('keeps the summary reset when v2 usage has no reset date', async () => {
  install(teamSummary, 'current', {
    availability: 'available',
    monthlyUsage: { usedCents: CURRENT_USED, limitCents: CURRENT_LIMIT }
  })

  const result = await fetchCursorRateLimits({
    authReadResult: { status: 'ok', session: session('42') }
  })

  expect(result.monthly?.usedPercent).toBe((CURRENT_USED / CURRENT_LIMIT) * 100)
  expect(result.monthly?.resetsAt).toBe(1798761600000)
  expect(result.monthly?.windowMinutes).toBe(44640)
  expect(result.monthly?.resetDescription).toBe(
    new Date(1798761600000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  )
})

it('keeps the summary when a supplied v2 reset is already past', async () => {
  install(teamSummary, 'current', {
    availability: 'available',
    monthlyUsage: {
      usedCents: CURRENT_USED,
      limitCents: CURRENT_LIMIT,
      resetsAt: '2020-02-01T00:00:00.000Z'
    }
  })

  const result = await fetchCursorRateLimits({
    authReadResult: { status: 'ok', session: session('42') }
  })

  expect(result.monthly?.usedPercent).toBe((STALE_USED / STALE_LIMIT) * 100)
})

it('keeps the summary when a supplied v2 reset is out of range', async () => {
  install(teamSummary, 'current', {
    availability: 'available',
    monthlyUsage: {
      usedCents: CURRENT_USED,
      limitCents: CURRENT_LIMIT,
      resetsAt: 9000000000000000
    }
  })

  const result = await fetchCursorRateLimits({
    authReadResult: { status: 'ok', session: session('42') }
  })

  expect(result.monthly?.usedPercent).toBe((STALE_USED / STALE_LIMIT) * 100)
})

it('keeps the fresh v2 percentage when only the reset is present and still current', async () => {
  install(teamSummary, 'current', {
    availability: 'available',
    monthlyUsage: {
      usedCents: CURRENT_USED,
      limitCents: CURRENT_LIMIT,
      resetsAt: RESETS_AT
    }
  })

  const result = await fetchCursorRateLimits({
    authReadResult: { status: 'ok', session: session('42') }
  })

  expect(result.monthly?.usedPercent).toBe((CURRENT_USED / CURRENT_LIMIT) * 100)
  expect(result.monthly?.resetsAt).toBe(1798761600000)
})

it('keeps the summary when the v2 period is not current', async () => {
  install(teamSummary, 'current', {
    availability: 'available',
    monthlyUsage: {
      usedCents: CURRENT_USED,
      limitCents: CURRENT_LIMIT,
      periodStart: '2020-01-01T00:00:00.000Z',
      resetsAt: '2020-02-01T00:00:00.000Z'
    }
  })

  const result = await fetchCursorRateLimits({
    authReadResult: { status: 'ok', session: session('42') }
  })

  expect(result.monthly?.usedPercent).toBe((STALE_USED / STALE_LIMIT) * 100)
})

it('does not reuse a team-scoped window after the same account selects another team', async () => {
  install(teamSummary)
  const read = await fetchCursorRateLimits({
    authReadResult: { status: 'ok', session: session('42') }
  })
  expect(read.usageMetadata?.teamProvenance).toBe(cursorTeamProvenance('42'))
  expect(read.usageMetadata?.teamProvenance).not.toBe('42')

  fetchMock.mockImplementation(async () => new Response(null, { status: 500 }))
  const otherTeam = await fetchCursorRateLimits({
    authReadResult: { status: 'ok', session: session('7') }
  })
  const sameTeam = await fetchCursorRateLimits({
    authReadResult: { status: 'ok', session: session('42') }
  })

  expect(otherTeam.usageMetadata?.attemptedTeamProvenance).toBe(cursorTeamProvenance('7'))
  expect(hasKnownProvenanceChange(read, otherTeam)).toBe(true)
  expect(hasKnownProvenanceChange(read, sameTeam)).toBe(false)
})

it('does not retry v2 before Retry-After, and still publishes the summary', async () => {
  let statusCalls = 0
  fetchMock.mockImplementation(async (url: string) => {
    if (!url.includes('usage-status')) {
      return Response.json(teamSummary)
    }
    statusCalls += 1
    return new Response(null, { status: 429, headers: { 'Retry-After': '60' } })
  })
  const first = await fetchCursorRateLimits({
    authReadResult: { status: 'ok', session: session('42') }
  })
  const second = await fetchCursorRateLimits({
    authReadResult: { status: 'ok', session: session('42') }
  })

  expect(first.status).toBe('ok')
  expect(first.monthly?.usedPercent).toBe((STALE_USED / STALE_LIMIT) * 100)
  expect(second.status).toBe('ok')
  expect(second.monthly?.usedPercent).toBe((STALE_USED / STALE_LIMIT) * 100)
  expect(statusCalls).toBe(1)
})

it('keeps the usage summary when v2 is unavailable or the request fails', async () => {
  install(teamSummary, 'unavailable')
  const unavailable = await fetchCursorRateLimits({
    authReadResult: { status: 'ok', session: session('42') }
  })
  expect(unavailable.monthly?.usedPercent).toBe((STALE_USED / STALE_LIMIT) * 100)

  install(teamSummary, 'http-error')
  const failed = await fetchCursorRateLimits({
    authReadResult: { status: 'ok', session: session('42') }
  })
  expect(failed.status).toBe('ok')
  expect(failed.monthly?.usedPercent).toBe((STALE_USED / STALE_LIMIT) * 100)

  install(teamSummary, 'throw')
  const offline = await fetchCursorRateLimits({
    authReadResult: { status: 'ok', session: session('42') }
  })
  expect(offline.monthly?.usedPercent).toBe((STALE_USED / STALE_LIMIT) * 100)
})

it('does not call v2 without a cached team id or for a non-team plan', async () => {
  const missingTeam = install(teamSummary)
  const withoutTeam = await fetchCursorRateLimits({
    authReadResult: { status: 'ok', session: session(null) }
  })
  expect(missingTeam.some((call) => call.url.includes('usage-status'))).toBe(false)
  expect(withoutTeam.monthly?.usedPercent).toBe((STALE_USED / STALE_LIMIT) * 100)

  const individual = install({
    membershipType: 'pro',
    limitType: 'user',
    individualUsage: { plan: { enabled: true, used: 10, limit: 100 } }
  })
  const pro = await fetchCursorRateLimits({
    authReadResult: { status: 'ok', session: session('42') }
  })
  expect(individual.some((call) => call.url.includes('usage-status'))).toBe(false)
  expect(pro.monthly?.usedPercent).toBe(10)
})

it('keeps the summary for an enterprise account with a normal plan pool', async () => {
  const calls = install({
    membershipType: 'enterprise',
    limitType: 'team',
    individualUsage: { plan: { enabled: true, used: 12, limit: 100 } }
  })

  const result = await fetchCursorRateLimits({
    authReadResult: { status: 'ok', session: session('42') }
  })

  expect(calls.some((call) => call.url.includes('usage-status'))).toBe(false)
  expect(result.monthly?.usedPercent).toBe(12)
})

it('does not keep stale model pools that would hide the v2 monthly meter', async () => {
  install({
    ...teamSummary,
    individualUsage: {
      plan: { enabled: false },
      overall: {
        enabled: true,
        used: STALE_USED,
        limit: STALE_LIMIT,
        autoPercentUsed: 10,
        apiPercentUsed: 20
      },
      onDemand: { enabled: true, used: 5, limit: 100 }
    }
  })

  const result = await fetchCursorRateLimits({
    authReadResult: { status: 'ok', session: session('42') }
  })

  expect(result.monthly?.usedPercent).toBe((CURRENT_USED / CURRENT_LIMIT) * 100)
  expect(result.buckets?.map((bucket) => bucket.name)).toEqual(['On-demand'])
})

it('reads the signed-in IDE team, not the admin fallback', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cursor-team-'))
  const path = join(dir, 'state.vscdb')
  const db = new SyncDatabase(path)
  try {
    db.exec('CREATE TABLE ItemTable (key TEXT, value TEXT)')
    db.prepare('INSERT INTO ItemTable (key, value) VALUES (?, ?)').run(
      'cursorAuth/cachedTeam',
      JSON.stringify({ teamId: 42, name: 'Example' })
    )
    db.prepare('INSERT INTO ItemTable (key, value) VALUES (?, ?)').run(
      'adminSettings.cachedTeamId',
      '7'
    )
  } finally {
    db.close()
  }

  try {
    expect(readCursorProfile(path)).toMatchObject({
      status: 'ok',
      profile: { teamId: '42' }
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
