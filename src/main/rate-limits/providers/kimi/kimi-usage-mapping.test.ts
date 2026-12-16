import { describe, expect, it } from 'vitest'
import { mapKimiUsageResponse } from './kimi-usage-mapping'

describe('mapKimiUsageResponse', () => {
  it('treats blank numeric strings as missing instead of zero', () => {
    const result = mapKimiUsageResponse({
      usage: { limit: '100', used: ' ', remaining: '20' },
      limits: [
        { window: { duration: 300, timeUnit: 'MINUTE' }, detail: { limit: '100', remaining: '' } }
      ],
      usages: { limit_month_total: { used_ratio: '' } }
    })
    expect(result.weekly?.usedPercent).toBe(80)
    expect(result.session).toBeNull()
    expect(result.monthly).toBeUndefined()
  })
})
