import { describe, expect, it } from 'vitest'
import { parseStepPlanUsage } from './step-usage-fetcher'

describe('parseStepPlanUsage', () => {
  it('shows known subscription and top-up quotas without turning unknown credits into a zero reading', () => {
    const usage = parseStepPlanUsage({
      schema_version: 1,
      scope: 'personal_account',
      plan: { family: 'token' },
      quota: {
        windows: [],
        credit_buckets: [
          { type: 'subscription', used_percent: 0, resets_at_ms: 1_900_000_000_000 },
          { type: 'topup', used_percent: 31, expires_at_ms: 1_900_000_100_000 },
          { type: 'topup', used_percent: null },
          { type: 'future', used_percent: 42 }
        ]
      }
    })

    expect(usage.status).toBe('ok')
    expect(usage.buckets).toEqual([
      {
        name: 'Subscription credits',
        usedPercent: 0,
        windowMinutes: 0,
        resetsAt: 1_900_000_000_000,
        resetDescription: null
      },
      {
        name: 'Top-up credits',
        usedPercent: 31,
        windowMinutes: 0,
        resetsAt: 1_900_000_100_000,
        resetDescription: null
      }
    ])
  })

  it('keeps unlimited coding windows and non-personal responses out of the quota readings', () => {
    const payload = {
      schema_version: 1,
      scope: 'personal_account',
      plan: { family: 'coding' },
      quota: {
        windows: [
          { id: 'five_hour', limited: false, used_percent: null },
          { id: 'weekly', limited: true, used_percent: 18 }
        ]
      }
    }
    expect(parseStepPlanUsage(payload)).toMatchObject({
      status: 'ok',
      session: null,
      weekly: { usedPercent: 18, windowMinutes: 10_080 }
    })
    expect(parseStepPlanUsage({ ...payload, scope: 'organization' })).toMatchObject({
      status: 'error',
      session: null,
      weekly: null,
      usageMetadata: { failureKind: 'parse' }
    })
  })
})
