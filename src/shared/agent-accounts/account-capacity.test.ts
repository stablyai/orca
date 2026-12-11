import { describe, expect, it } from 'vitest'
import { accountCapacity, AccountBudgetsSchema, type AccountBudget } from './account-capacity'
import type { ProviderRateLimits } from '../agent-usage/rate-limits/rate-limit-types'

const now = 1_800_000_000_000
const reading: ProviderRateLimits = {
  provider: 'claude',
  status: 'ok',
  error: null,
  updatedAt: now,
  session: null,
  weekly: {
    usedPercent: 40,
    windowMinutes: 10080,
    resetsAt: now + 2 * 86_400_000,
    resetDescription: null
  }
}
const budget: AccountBudget = {
  windows: { weekly: { minimumPercent: 10, otherUsePerDayPercent: 15, inFlightPercent: 5 } }
}

describe('capacity reserved until reset', () => {
  it('releases forecast reserve as reset approaches, retaining the floor and in-flight margin', () => {
    expect(accountCapacity(reading, budget, now).windows[0]).toMatchObject({
      remainingPercent: 60,
      reservedPercent: 40,
      inFlightPercent: 5,
      availablePercent: 15
    })
    const tomorrow = now + 86_400_000
    expect(
      accountCapacity({ ...reading, updatedAt: tomorrow }, budget, tomorrow).windows[0]
    ).toMatchObject({ reservedPercent: 25, availablePercent: 30 })
  })
  it('keeps protected capacity unavailable with stale readings or an unconfirmed reset', () => {
    expect(accountCapacity(reading, budget, now + 300_001).status).toBe('unknown')
    expect(
      accountCapacity({ ...reading, weekly: { ...reading.weekly!, resetsAt: now } }, budget, now)
        .status
    ).toBe('unknown')
    expect(
      accountCapacity({ ...reading, weekly: { ...reading.weekly!, resetsAt: null } }, budget, now)
        .status
    ).toBe('unknown')
  })
  it('honors every applicable window and expires temporary reserve without rewriting settings', () => {
    const policy: AccountBudget = {
      windows: {
        weekly: {
          minimumPercent: 10,
          otherUsePerDayPercent: 0,
          inFlightPercent: 0,
          temporary: { percent: 60, until: now + 1000 }
        }
      }
    }
    expect(accountCapacity(reading, policy, now).status).toBe('reserved')
    expect(accountCapacity(reading, policy, now + 1000).status).toBe('available')
    expect(
      accountCapacity(
        {
          ...reading,
          session: {
            usedPercent: 100,
            windowMinutes: 300,
            resetsAt: now + 1000,
            resetDescription: null
          }
        },
        policy,
        now
      ).status
    ).toBe('exhausted')
  })
  it('rejects malformed persisted budgets instead of removing their protection', () => {
    expect(AccountBudgetsSchema.safeParse({ claude: { work: budget } }).success).toBe(true)
    expect(
      AccountBudgetsSchema.safeParse({
        claude: {
          work: {
            windows: {
              weekly: { minimumPercent: -1, otherUsePerDayPercent: 0, inFlightPercent: 0 }
            }
          }
        }
      }).success
    ).toBe(false)
  })
})
