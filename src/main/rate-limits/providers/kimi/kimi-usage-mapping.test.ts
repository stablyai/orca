import { describe, expect, it } from 'vitest'
import { mapKimiUsageResponse } from './kimi-usage-mapping'

describe('mapKimiUsageResponse', () => {
  it('ignores leftover weekly usage and keeps the 5-hour and monthly windows', () => {
    const result = mapKimiUsageResponse({
      usage: {
        limit: '100',
        remaining: '100',
        resetTime: '2026-12-28T07:15:12.241333Z'
      },
      limits: [
        {
          window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' },
          detail: {
            limit: '100',
            remaining: '100',
            resetTime: '2026-12-25T08:15:12.241333Z'
          }
        }
      ],
      usages: {
        limit_month_total: {
          used_ratio: 0.0753,
          reset_time: '2027-01-22T07:15:12Z'
        }
      }
    })

    expect(result.weekly).toBeNull()
    expect(result.session?.usedPercent).toBe(0)
    expect(result.session?.windowMinutes).toBe(300)
    expect(result.session?.resetsAt).toBe(1798186512241)
    expect(result.monthly?.usedPercent).toBe(7.53)
    expect(result.monthly?.windowMinutes).toBe(43200)
    expect(result.monthly?.resetsAt).toBe(1800602112000)
    expect(result.status).toBe('ok')
  })
})
