import { describe, expect, it } from 'vitest'
import { normalizeModelForPricing } from './codex-model-pricing'

describe('normalizeModelForPricing', () => {
  it.each([
    ['gpt-5-codex-2025-09-15-xhigh', 'gpt-5'],
    ['gpt-6.2-sol-2026-11-01 (medium)', 'gpt-6.2-sol'],
    ['gpt-6.3-astra-2026-12-11 (high)', 'gpt-6.3-astra'],
    ['gpt-5.6-2026-11-01', 'gpt-5.6-sol'],
    ['gpt-5.1-codex-mini', 'gpt-5.1-codex-mini'],
    ['gpt-5.1-codex-high', 'gpt-5.1-codex']
  ])('maps %s to %s', (model, expected) => {
    expect(normalizeModelForPricing(model)).toBe(expected)
  })
})
