import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatDateRange } from './share-card-utils'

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
