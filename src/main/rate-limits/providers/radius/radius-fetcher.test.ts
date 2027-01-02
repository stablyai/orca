import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as httpClient from '../../../network/http-client'
import { radiusBudgetWindowsFromUsage } from './radius-budgets'
import {
  clearRadiusBalanceCache,
  fetchRadiusRateLimits,
  parseRadiusBalancePayload,
  radiusReadingFromBilling
} from './radius-fetcher'

const NOW = Date.parse('2026-12-29T12:00:00Z')

let dir = ''

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

beforeEach(() => {
  clearRadiusBalanceCache()
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})

async function writeLogin(): Promise<string> {
  dir = await mkdtemp(join(tmpdir(), 'pi-radius-fetch-'))
  const accountDir = join(dir, '.pi', 'agent')
  await mkdir(accountDir, { recursive: true })
  await writeFile(
    join(accountDir, 'auth.json'),
    JSON.stringify({
      radius: {
        type: 'oauth',
        access: 'dummy-radius-access',
        refresh: 'dummy-radius-refresh',
        expires: NOW + 3_600_000,
        gateway: 'https://radius.pi.dev'
      }
    })
  )
  return accountDir
}

function mockResponses(byPath: Record<string, () => Response>): void {
  const mockFetch = vi.fn<typeof fetch>(async (url) => {
    const path = new URL(String(url)).pathname
    const respond = byPath[path]
    if (!respond) {
      return json({ error: 'not found' }, 404)
    }
    return respond()
  })
  vi.spyOn(httpClient, 'getMainHttpClient').mockReturnValue({
    fetch: mockFetch,
    proxySession: () => null
  })
}

it('maps an unexpired Pi login to the credit balance and month-to-date charges', async () => {
  const accountDir = await writeLogin()
  mockResponses({
    '/v1/context': () => json({ organization: { id: 'org_123' } }),
    '/v1/organizations/org_123/billing/balance': () =>
      json({
        ok: true,
        currency: 'USD',
        balance: { credit_balance: 25.5, reserved: 5.5, available: 20, updated_at: null }
      }),
    '/v1/organizations/org_123/billing': () =>
      json({
        ok: true,
        currency: 'USD',
        as_of: '2026-12-29T12:00:00Z',
        balance: { credit_balance: 25.5, reserved: 5.5, available: 20, updated_at: null },
        current_period: {
          starts_at: '2026-12-01T00:00:00Z',
          ends_at: '2027-01-01T00:00:00Z',
          actual_charged: 7.25,
          actual_charge_count: 3
        }
      })
  })

  const reading = await fetchRadiusRateLimits({ accountDir, now: NOW, env: {} })

  expect(reading).toMatchObject({
    provider: 'radius',
    status: 'ok',
    error: null,
    updatedAt: NOW,
    session: null,
    weekly: null,
    prepaidBalance: {
      available: true,
      entries: [{ currencyCode: 'USD', total: 25.5, granted: 0, toppedUp: 0 }]
    },
    extraUsage: {
      enabled: true,
      unit: 'currency',
      balance: null,
      currencyCode: 'USD',
      spent: 7.25,
      spendLimit: null
    }
  })
})

it('shows a sign-in state instead of an error when Pi has no unexpired Radius login', async () => {
  dir = await mkdtemp(join(tmpdir(), 'pi-radius-missing-'))
  const reading = await fetchRadiusRateLimits({ accountDir: dir, now: NOW, env: {} })
  expect(reading.status).toBe('unavailable')
  expect(reading.usageMetadata?.failureKind).toBe('missing-credentials')
  expect(reading.error).toBe('Sign in to Radius in Pi')
})

it('maps a rejected token to stale-token', async () => {
  const accountDir = await writeLogin()
  mockResponses({
    '/v1/context': () => json({ error: 'unauthorized' }, 401)
  })

  const reading = await fetchRadiusRateLimits({ accountDir, now: NOW, env: {} })
  expect(reading.status).toBe('error')
  expect(reading.usageMetadata?.failureKind).toBe('stale-token')
})

it('keeps the balance when the billing summary is refused', async () => {
  const accountDir = await writeLogin()
  mockResponses({
    '/v1/context': () => json({ organization: { id: 'org_123' } }),
    '/v1/organizations/org_123/billing/balance': () =>
      json({ currency: 'USD', balance: { credit_balance: 3, reserved: 0, available: 3 } }),
    '/v1/organizations/org_123/billing': () => json({ error: 'forbidden' }, 403),
    '/v1/organizations/org_123/billing/plan-overflow': () => json({ error: 'forbidden' }, 403)
  })

  const reading = await fetchRadiusRateLimits({ accountDir, now: NOW, env: {} })
  expect(reading.status).toBe('ok')
  expect(reading.prepaidBalance?.entries[0]?.total).toBe(3)
  expect(reading.extraUsage?.unit === 'currency' ? reading.extraUsage.spent : undefined).toBeNull()
  // An owner-only switch this member cannot read stays unknown instead of failing the reading.
  expect(reading.usageMetadata?.radiusPlanOverflow).toBeUndefined()
})

it('maps a budget to the monthly window and its shorter periods to named buckets', async () => {
  const accountDir = await writeLogin()
  mockResponses({
    '/v1/context': () => json({ organization: { id: 'org_123' } }),
    '/v1/organizations/org_123/billing/balance': () =>
      json({ currency: 'USD', balance: { credit_balance: 25.5, reserved: 0, available: 25.5 } }),
    '/v1/organizations/org_123/billing': () => json({ error: 'forbidden' }, 403),
    '/v1/organizations/org_123/billing/plan-overflow': () =>
      json({ ok: true, plan_overflow_enabled: false }),
    '/v1/organizations/org_123/budgets/usage': () =>
      json({
        ok: true,
        currency: 'USD',
        canManageBudgets: false,
        overview: {
          asOf: '2026-12-29T12:00:00Z',
          selection: { kind: 'principal', principalId: 'usr_1' },
          budgets: [
            {
              budget: { id: 'bdg_plan', name: 'Team plan', enabled: true, group: null },
              limits: [
                {
                  period: 'five_hours',
                  perMember: {
                    limit: 5,
                    used: 4,
                    resetAt: '2026-12-29T16:00:00Z',
                    kind: 'principal'
                  },
                  shared: null
                },
                {
                  period: 'week',
                  perMember: {
                    limit: 40,
                    used: 10,
                    resetAt: '2027-01-03T00:00:00Z',
                    kind: 'principal'
                  },
                  shared: null
                },
                {
                  period: 'month',
                  perMember: {
                    limit: 80,
                    used: 50,
                    resetAt: '2027-01-01T00:00:00Z',
                    kind: 'principal'
                  },
                  shared: null
                }
              ]
            }
          ]
        }
      })
  })

  const reading = await fetchRadiusRateLimits({ accountDir, now: NOW, env: {} })

  expect(reading.status).toBe('ok')
  expect(reading.monthly).toEqual({
    usedPercent: 62.5,
    windowMinutes: 43_200,
    resetsAt: Date.parse('2027-01-01T00:00:00Z'),
    resetDescription: null
  })
  expect(reading.buckets).toEqual([
    {
      id: 'bdg_plan:five_hours',
      name: 'Team plan',
      group: 'Team plan',
      usedPercent: 80,
      windowMinutes: 300,
      resetsAt: Date.parse('2026-12-29T16:00:00Z'),
      resetDescription: null
    },
    {
      id: 'bdg_plan:week',
      name: 'Team plan',
      group: 'Team plan',
      usedPercent: 25,
      windowMinutes: 10_080,
      resetsAt: Date.parse('2027-01-03T00:00:00Z'),
      resetDescription: null
    }
  ])
  expect(reading.prepaidBalance?.entries[0]?.total).toBe(25.5)
  expect(reading.usageMetadata?.radiusPlanOverflow).toBe(false)
})

it('parses every budget period and reset time, and skips limits that cannot become a meter', () => {
  const windows = radiusBudgetWindowsFromUsage({
    currency: 'USD',
    overview: {
      budgets: [
        {
          budget: { id: 'bdg_default', name: 'Default', enabled: true, group: null },
          limits: [
            {
              period: 'month',
              perMember: { limit: '100', used: '25', resetAt: '2027-01-01T00:00:00Z' }
            },
            {
              period: 'day',
              // A manager's audience average has no used amount, so the enforced shared pool wins.
              perMember: { limit: 10, used: null, resetAt: null, kind: 'average' },
              shared: { limit: 50, used: 20, resetAt: 'not a date' }
            },
            { period: 'five_hours', perMember: { limit: 0, used: 0, resetAt: null } }
          ]
        },
        {
          budget: { id: 'bdg_off', name: 'Paused', enabled: false, group: null },
          limits: [{ period: 'month', shared: { limit: 10, used: 5, resetAt: null } }]
        },
        {
          budget: { id: 'bdg_group', name: 'Design', enabled: true, group: { id: 'grp_1' } },
          limits: [{ period: 'year', shared: { limit: 10, used: 5, resetAt: null } }]
        }
      ]
    }
  })

  expect(windows.monthly).toEqual({
    usedPercent: 25,
    windowMinutes: 43_200,
    resetsAt: Date.parse('2027-01-01T00:00:00Z'),
    resetDescription: null
  })
  expect(windows.buckets).toEqual([
    {
      id: 'bdg_default:day',
      name: 'Default',
      group: 'Default',
      usedPercent: 40,
      windowMinutes: 1_440,
      resetsAt: null,
      resetDescription: null
    }
  ])
  expect(radiusBudgetWindowsFromUsage({ overview: {} })).toEqual({ monthly: null, buckets: [] })
})

it('rejects a malformed balance payload instead of inventing a number', () => {
  expect(
    parseRadiusBalancePayload({
      currency: 'USD',
      balance: { credit_balance: 'NaN', reserved: 0, available: 0 }
    })
  ).toBeNull()
  expect(
    radiusReadingFromBilling(
      { currency: 'USD', balance: { credit_balance: 4, reserved: 0, available: 4 } },
      { currency: 'EUR', current_period: { actual_charged: 9 } },
      NOW
    ).extraUsage
  ).toMatchObject({ spent: null })
})
