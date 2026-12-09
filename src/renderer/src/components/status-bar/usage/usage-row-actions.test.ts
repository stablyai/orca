import { expect, it } from 'vitest'
import { needsUsageRefresh } from './usage-row-actions'

it('offers a refresh when the only exhausted reading is a named weekly limit', () => {
  expect(
    needsUsageRefresh(
      {
        provider: 'codex',
        status: 'ok',
        session: null,
        weekly: null,
        weeklyBuckets: [
          {
            name: 'Spark',
            usedPercent: 100,
            windowMinutes: 10_080,
            resetsAt: null,
            resetDescription: null
          }
        ],
        updatedAt: 1,
        error: null
      },
      1
    )
  ).toBe(true)
})
