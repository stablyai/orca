import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatDateRange, getDailySegments, getTotalTokens } from './share-card-utils'

describe('formatDateRange', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('starts the range on the first day the usage totals count', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 1, 15))

    expect(formatDateRange('7d', 'en-US')).toBe('Nov 25 – Dec 1, 2026')
  })
})

describe('getDailySegments', () => {
  it('stacks each day to the total printed above its bar', () => {
    const codexDay = {
      day: '2026-12-01',
      inputTokens: 1_000,
      cachedInputTokens: 900,
      outputTokens: 200,
      reasoningOutputTokens: 150,
      totalTokens: 1_200
    }
    const claudeDay = {
      day: '2026-12-01',
      inputTokens: 100,
      outputTokens: 200,
      cacheReadTokens: 900,
      cacheWriteTokens: 50
    }

    for (const day of [codexDay, claudeDay]) {
      const stacked = getDailySegments(day).reduce((sum, segment) => sum + segment.value, 0)
      expect(stacked).toBe(getTotalTokens(day))
    }
    expect(getTotalTokens(codexDay)).toBe(1_200)
  })
})
