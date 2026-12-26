import { expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  getHeadlineLimits,
  getUsageHeadlineSection,
  sortUsageRosterProviders
} from './usage-headline-sections'

it.each([4, 40])('classifies each of %i Antigravity groups once per reading', (groups) => {
  let classified = 0
  const pool = (group: string, usedPercent: number) => ({
    get id() {
      classified++
      return undefined
    },
    name: group,
    group,
    usedPercent,
    windowMinutes: 300,
    resetsAt: null,
    resetDescription: null
  })
  const buckets = [
    ...Array.from({ length: groups - 1 }, (_, index) => pool(`Gemini ${index}`, index)),
    pool('Claude and GPT models', 100)
  ]
  const limits: ProviderRateLimits = {
    provider: 'antigravity',
    status: 'ok',
    session: null,
    weekly: null,
    buckets,
    updatedAt: 1,
    error: null
  }

  sortUsageRosterProviders([limits])
  const headline = getUsageHeadlineSection(limits, undefined, 'all')!
  const shown = getHeadlineLimits(limits, headline.window)

  expect(shown.map(({ window }) => window)).toEqual([buckets[groups - 3], buckets[groups - 2]])
  expect(classified).toBe(groups)
})
