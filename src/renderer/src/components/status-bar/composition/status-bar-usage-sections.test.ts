import { expect, it } from 'vitest'
import { DEFAULT_ANTIGRAVITY_USAGE_METRIC } from '../../../../../shared/agent-usage/display/antigravity-usage-metric'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getStatusBarUsageSections } from './status-bar-usage-sections'

const bucket = (name: string, usedPercent: number) => ({
  name,
  usedPercent,
  windowMinutes: 0,
  resetsAt: null,
  resetDescription: null
})

it('shows a Copilot Free chat headline in Detailed mode when there is no AIC bucket (#56769)', () => {
  const free: ProviderRateLimits = {
    provider: 'copilot',
    status: 'ok',
    session: null,
    weekly: null,
    monthly: null,
    buckets: [bucket('Chat', 10), bucket('Completions', 2)],
    updatedAt: 1,
    error: null
  }
  expect(
    getStatusBarUsageSections(free, 'verbose', DEFAULT_ANTIGRAVITY_USAGE_METRIC).map((s) => [
      s.label,
      s.window.usedPercent
    ])
  ).toEqual([['Chat', 10]])
})
