import { describe, expect, it } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitBucket
} from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { usageSummaryWithoutResetWindows } from '../../../../../../shared/agent-usage/rate-limits/without-reset-windows'
import { getUsageHeadlineSection } from '../../../status-bar/usage/usage-headline-sections'
import { accountUsageWindows } from './account-usage-limits'

const NOW = 1_800_000_000_000
const MINUTE = 60_000

const bucket = (group: string, windowMinutes: number, resetsAt: number): RateLimitBucket => ({
  id: `gemini-${group}-${windowMinutes}`,
  name: group,
  group,
  usedPercent: 35,
  windowMinutes,
  resetsAt,
  resetDescription: null
})

function slots(buckets: RateLimitBucket[]) {
  const observed: ProviderRateLimits = {
    provider: 'antigravity',
    session: null,
    weekly: null,
    buckets,
    updatedAt: NOW - 90 * MINUTE,
    error: null,
    status: 'ok'
  }
  const limits = usageSummaryWithoutResetWindows(observed, NOW)
  return accountUsageWindows(limits, getUsageHeadlineSection(limits)!, observed, NOW).map(
    (slot) => [slot.label, 'reset' in slot ? slot.reset?.resetsAt : slot.window?.resetsAt]
  )
}

describe('accountUsageWindows', () => {
  const live = bucket('Gemini Flash', 10_080, NOW + 600 * MINUTE)
  const pro = bucket('Gemini Pro', 300, NOW - 60 * MINUTE)
  const flash = bucket('Gemini Flash', 300, NOW - 40 * MINUTE)

  it('names a reset slot after the limit whose reset it shows, the latest of that length', () => {
    expect(slots([pro, live])[0]).toEqual(['Gemini Pro 5h', pro.resetsAt])
    expect(slots([pro, flash, live])[0]).toEqual(['Gemini Flash 5h', flash.resetsAt])
    expect(slots([flash, pro, live])[0]).toEqual(['Gemini Flash 5h', flash.resetsAt])
  })

  it('keeps the live group on a slot that nothing was read for', () => {
    expect(slots([live])[0]).toEqual(['Gemini Flash 5h', undefined])
  })
})
