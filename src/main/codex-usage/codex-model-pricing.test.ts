import { describe, expect, it } from 'vitest'
import { normalizeModelForPricing } from './codex-model-pricing'
import { estimateCostUsd } from './codex-usage-cost-estimate'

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

it('charges the long-context Fast rate only where OpenAI publishes one', () => {
  const tokens = {
    inputTokens: 2_000_000,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    longContextInputTokens: 1_000_000,
    longContextCachedInputTokens: 0,
    longContextCacheWriteTokens: 0,
    longContextOutputTokens: 0
  }
  expect(estimateCostUsd('gpt-5.5 (fast)', tokens)).toBeCloseTo(12.5 + 10, 10)
  expect(estimateCostUsd('gpt-5.4 (fast)', tokens)).toBeCloseTo(5 + 5, 10)
  expect(estimateCostUsd('gpt-6.3-astra (fast)', tokens)).toBeCloseTo(16 + 32, 10)
})
