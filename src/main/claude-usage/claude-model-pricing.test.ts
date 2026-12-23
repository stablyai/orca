import { describe, expect, it } from 'vitest'
import { normalizeModelForPricing } from './claude-model-pricing'

describe('normalizeModelForPricing zero-minor aliases', () => {
  it.each([
    ['claude-sonnet-4-0', 'claude-sonnet-4'],
    ['claude-opus-4-0', 'claude-opus-4'],
    ['anthropic/claude-sonnet-4.0', 'claude-sonnet-4'],
    ['claude-sonnet-4-0[1m]', 'claude-sonnet-4'],
    ['claude-sonnet-4-20250514', 'claude-sonnet-4'],
    ['claude-opus-5.0', 'claude-opus-5'],
    ['claude-sonnet-4-5', 'claude-sonnet-4-5'],
    ['claude-sonnet-9-0', null],
    ['claude-sonnet-4-9', null]
  ])('maps %s to %s', (model, expected) => {
    expect(normalizeModelForPricing(model)).toBe(expected)
  })
})
