import { expect, it } from 'vitest'
import {
  chooseUsageRowLayout,
  usageLevelShowsBothQuotas,
  type UsageChipFacts,
  type UsageRowWidths
} from './status-bar-usage-collapse'

it('shows both quotas at every level except the tightest-only form (#72032)', () => {
  expect(usageLevelShowsBothQuotas(0, true)).toBe(true)
  expect(usageLevelShowsBothQuotas(1, true)).toBe(true)
  expect(usageLevelShowsBothQuotas(2, true)).toBe(false)
  expect(usageLevelShowsBothQuotas(0, false)).toBe(false)
  expect(usageLevelShowsBothQuotas(2, false)).toBe(false)
})

it('falls back to the tightest-only form when wider forms overflow', () => {
  const widths: UsageRowWidths = {
    available: 85,
    chipGap: 10,
    unitLabelWidth: 10,
    moreChipWidth: 20,
    chips: { codex: [90, 80, 30] }
  }
  const chips: UsageChipFacts[] = [
    { provider: 'codex', urgent: false, percentage: [true, true, true] }
  ]
  expect(chooseUsageRowLayout(widths, chips)).toEqual({ level: 2, collapsed: [] })
})
