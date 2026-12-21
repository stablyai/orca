import { expect, it } from 'vitest'
import { formatTokens } from './usage-formatters'

it('carries a token count that rounds up to 1000.0k into M', () => {
  expect(formatTokens(999_960, 'en-US')).toBe('1.0M')
  expect(formatTokens(999_940, 'en-US')).toBe('999.9k')
  expect(formatTokens(999, 'en-US')).toBe('999')
})

it('carries a token count that rounds up to 1000.0M into B', () => {
  expect(formatTokens(999_960_000, 'en-US')).toBe('1.0B')
  expect(formatTokens(999_940_000, 'en-US')).toBe('999.9M')
  expect(formatTokens(1_500_000_000, 'en-US')).toBe('1.5B')
})
