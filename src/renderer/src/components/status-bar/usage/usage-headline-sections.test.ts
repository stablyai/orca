import { expect, it } from 'vitest'
import { getTightestUsageSection } from './usage-headline-sections'

it('names the weekly limit when a spent 5h window resets with it', () => {
  const spent = { usedPercent: 100, resetsAt: 2_000, resetDescription: null }
  const headline = getTightestUsageSection(
    {
      provider: 'claude',
      session: { ...spent, windowMinutes: 300 },
      weekly: { ...spent, windowMinutes: 10_080 },
      updatedAt: 0,
      error: null,
      status: 'ok'
    },
    undefined,
    'primary',
    1_000
  )
  expect(headline?.window.windowMinutes).toBe(10_080)
})
