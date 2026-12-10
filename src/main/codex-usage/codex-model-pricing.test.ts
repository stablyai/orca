import { expect, it } from 'vitest'
import { estimateCostUsd } from './codex-usage-cost-estimate'
import { normalizeModelForPricing } from './codex-model-pricing'

it('prices dated snapshot IDs of exact-matched model families instead of dropping their cost', () => {
  expect(normalizeModelForPricing('gpt-5-2025-08-07')).toBe('gpt-5')
  expect(normalizeModelForPricing('gpt-5-2025-08-07 (high)')).toBe('gpt-5')
  expect(normalizeModelForPricing('gpt-5-codex-2025-09-15')).toBe('gpt-5')
  expect(normalizeModelForPricing('gpt-5-codex-2025-09-15-xhigh')).toBe('gpt-5')
  expect(normalizeModelForPricing('gpt-6.1-terra-2026-10-01')).toBe('gpt-6.1-terra')
  expect(normalizeModelForPricing('gpt-6.2-astra-2026-11-01')).toBe('gpt-6.2-astra')
  expect(normalizeModelForPricing('gpt-6.2-sol-2026-11-01')).toBe('gpt-6.2-sol')
})

it('keeps unpriced gpt-5 variants and malformed suffixes rejected while dotted snapshots stay priced', () => {
  expect(normalizeModelForPricing('gpt-5-mini-2025-08-07')).toBe(null)
  expect(normalizeModelForPricing('gpt-5-nano-2025-08-07')).toBe(null)
  expect(normalizeModelForPricing('gpt-5-pro-2025-08-07')).toBe(null)
  expect(normalizeModelForPricing('gpt-5-chat-2025-08-07')).toBe(null)
  expect(normalizeModelForPricing('gpt-5-2025-08-07-extra')).toBe(null)
  expect(normalizeModelForPricing('gpt-5.1-2025-11-13')).toBe('gpt-5.1')
  expect(normalizeModelForPricing('gpt-5.6')).toBe('gpt-5.6-sol')
})

it('estimates cost for a rollout session recorded under a dated snapshot ID', () => {
  const tokens = {
    inputTokens: 1_000_000,
    cachedInputTokens: 0,
    outputTokens: 0,
    longContextInputTokens: 0,
    longContextCachedInputTokens: 0,
    longContextOutputTokens: 0
  }
  expect(estimateCostUsd('gpt-5-2025-08-07', tokens)).toBe(1.25)
  expect(estimateCostUsd('gpt-5-mini-2025-08-07', tokens)).toBe(null)
})
