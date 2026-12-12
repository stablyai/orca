import { describe, expect, it } from 'vitest'
import { formatAutomationRelativeTime } from './automation-page-parts'

describe('formatAutomationRelativeTime', () => {
  it('moves to the next unit when rounding reaches it', () => {
    const now = Date.UTC(2026, 0, 15, 12)
    expect(formatAutomationRelativeTime(now + 3_585_000, now, undefined, 'en')).toBe('in 1h')
    expect(formatAutomationRelativeTime(now - 85_500_000, now, undefined, 'en')).toBe('1d ago')
  })
})
