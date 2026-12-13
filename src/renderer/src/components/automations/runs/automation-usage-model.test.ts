import { describe, expect, it } from 'vitest'
import { formatAutomationTokens } from './automation-usage-model'

describe('formatAutomationTokens', () => {
  it('carries rounding into the next unit and precision band', () => {
    expect(formatAutomationTokens(999_499, 'en')).toBe('999k')
    expect(formatAutomationTokens(999_500, 'en')).toBe('1.0M')
    expect(formatAutomationTokens(9_999, 'en')).toBe('10k')
    expect(formatAutomationTokens(9_999_999, 'en')).toBe('10M')
    expect(formatAutomationTokens(999_499_000, 'en')).toBe('999M')
    expect(formatAutomationTokens(999_500_000, 'en')).toBe('1.0B')
  })
})
