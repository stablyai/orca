import { expect, it } from 'vitest'
import { mapCodexRpcRateLimits } from './codex-rpc-rate-limit-mapper'

it('keeps explicitly weekly model limits separate from a legacy secondary of unknown duration', () => {
  const limits = mapCodexRpcRateLimits({
    rateLimits: { secondary: { usedPercent: 95 } },
    rateLimitsByLimitId: {
      spark: { limitName: 'Spark', primary: { windowDurationMins: 10080, usedPercent: 0 } },
      daily: { secondary: { windowDurationMins: 1440, usedPercent: 100 } }
    }
  })
  expect(limits.weekly).toMatchObject({ usedPercent: 95, durationEstimated: true })
  expect(limits.weeklyBuckets).toEqual([
    { name: 'Spark', usedPercent: 0, windowMinutes: 10080, resetsAt: null, resetDescription: null }
  ])
})
