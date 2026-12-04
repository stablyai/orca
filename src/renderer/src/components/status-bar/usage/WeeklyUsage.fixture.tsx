import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { base, win, RosterHarness } from './usage-roster-fixture-frame'
const HOUR = 3_600_000
const DAY = 24 * HOUR

// Identical account and pool readings for comparing automatic, weekly and remaining displays.
const weeklyPools: ProviderRateLimits = {
  ...base('antigravity'),
  buckets: [
    { ...win(98, 300, 2 * HOUR), name: 'Gemini · 5h', group: 'Gemini models' },
    { ...win(42, 10_080, 3 * DAY), name: 'Gemini · Weekly', group: 'Gemini models' },
    { ...win(0, 10_080, 4 * DAY), name: 'Claude · Weekly', group: 'Claude models' }
  ]
}

export const rosterWeeklyPools = defineFixture({
  width: 480,
  store: { statusBarUsageMode: 'compact', usagePercentageDisplay: 'used' },
  render: () => (
    <RosterHarness
      providers={[
        weeklyPools,
        {
          ...base('claude'),
          session: win(12, 300, HOUR),
          weekly: win(33, 10_080, 3 * DAY),
          fableWeekly: win(100, 10_080, 3 * DAY)
        },
        {
          ...base('minimax'),
          weeklyBuckets: [{ name: 'MiniMax M3', ...win(26, 10_080, 2 * DAY) }]
        },
        { ...base('cursor'), monthly: win(90, 43_200, 15 * DAY) }
      ]}
      mode="compact"
      width={480}
    />
  )
})

export const rosterAntigravityWeekly = defineFixture({
  width: 324,
  store: {
    statusBarUsageMode: 'compact',
    usagePercentageDisplay: 'used',
    statusBarWeeklyOnly: true
  },
  render: () => <RosterHarness providers={[weeklyPools]} mode="compact" width={324} />
})
