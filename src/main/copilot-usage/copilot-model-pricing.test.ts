import { describe, expect, it } from 'vitest'
import { estimateCostUsd } from './copilot-usage-cost-estimate'
import { parseCopilotUsageRow } from './copilot-usage-row-parsing'
import { normalizeModelForPricing, resolveCopilotTokenRates } from './copilot-model-pricing'
import type { CopilotUsageRow } from './types'

describe('copilot model pricing', () => {
  it('normalizes Codex-style GPT aliases and reasoning tiers', () => {
    expect(normalizeModelForPricing('gpt-6-luna-high')).toBe('gpt-6-luna')
    expect(normalizeModelForPricing('GPT-5.6-LUNA')).toBe('gpt-5.6-luna')
    expect(resolveCopilotTokenRates('gpt-6-luna')).not.toBeNull()
  })

  it('treats auto and empty Copilot labels as unpriced', () => {
    expect(normalizeModelForPricing('auto')).toBeNull()
    expect(normalizeModelForPricing('')).toBeNull()
    expect(normalizeModelForPricing('copilot-proprietary-label')).toBeNull()
  })

  it('estimates API-equivalent USD from token counts without nano_aiu', () => {
    const cost = estimateCostUsd('gpt-6-luna', {
      inputTokens: 1_000_000,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      longContextInputTokens: 0,
      longContextCachedInputTokens: 0,
      longContextCacheWriteTokens: 0,
      longContextOutputTokens: 0
    })
    expect(cost).toBeCloseTo(0.1, 5)
  })

  it('prices Gemini Pro long-context requests above the 200k prompt gate', () => {
    const noLongContext = {
      longContextInputTokens: 0,
      longContextCachedInputTokens: 0,
      longContextCacheWriteTokens: 0,
      longContextOutputTokens: 0
    }
    expect(resolveCopilotTokenRates('gemini-2.5-pro')).toMatchObject({
      longContextThresholdTokens: 200_000,
      longContext: { input: 2.5, output: 15 }
    })
    const gemini25Long = estimateCostUsd('gemini-2.5-pro', {
      inputTokens: 300_000,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      longContextInputTokens: 300_000,
      longContextCachedInputTokens: 0,
      longContextCacheWriteTokens: 0,
      longContextOutputTokens: 0
    })
    const gemini25ShortTier = estimateCostUsd('gemini-2.5-pro', {
      inputTokens: 300_000,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      ...noLongContext
    })
    expect(gemini25Long).toBeCloseTo(0.75, 5)
    expect(gemini25ShortTier).toBeCloseTo(0.375, 5)

    const gemini31Long = estimateCostUsd('gemini-3.1-pro', {
      inputTokens: 300_000,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      longContextInputTokens: 300_000,
      longContextCachedInputTokens: 0,
      longContextCacheWriteTokens: 0,
      longContextOutputTokens: 0
    })
    const gemini31Base = estimateCostUsd('gemini-3.1-pro', {
      inputTokens: 100_000,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      ...noLongContext
    })
    expect(gemini31Long).toBeCloseTo(1.2, 5)
    expect(gemini31Base).toBeCloseTo(0.2, 5)
  })

  it('marks gemini-2.5-pro rows above the Google long-context gate before aggregation', () => {
    const row = (overrides: Partial<CopilotUsageRow>): CopilotUsageRow => ({
      id: 1,
      session_id: 'session-1',
      event_id: 'evt-1',
      model: 'gemini-2.5-pro',
      copilot_usage_model: null,
      input_tokens: 100,
      output_tokens: 10,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      reasoning_tokens: 0,
      created_at: '2026-05-01T10:00:00.000Z',
      cwd: null,
      ...overrides
    })
    expect(
      parseCopilotUsageRow(row({ input_tokens: 300_000, output_tokens: 10 }))
        ?.longContextInputTokens
    ).toBe(300_000)
    expect(
      parseCopilotUsageRow(row({ input_tokens: 100_000, output_tokens: 10 }))
        ?.longContextInputTokens
    ).toBe(0)
  })

  it('prices a single gpt-5.4 long-context request at the long-context tier', () => {
    // 300k input clears the 272k Codex gate; base would be $0.75, long-context is $1.50.
    const cost = estimateCostUsd('gpt-5.4', {
      inputTokens: 300_000,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      longContextInputTokens: 300_000,
      longContextCachedInputTokens: 0,
      longContextCacheWriteTokens: 0,
      longContextOutputTokens: 0
    })
    expect(cost).toBeCloseTo(1.5, 5)
    const shortOnly = estimateCostUsd('gpt-5.4', {
      inputTokens: 300_000,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      longContextInputTokens: 0,
      longContextCachedInputTokens: 0,
      longContextCacheWriteTokens: 0,
      longContextOutputTokens: 0
    })
    // Aggregating several short requests must keep base rates when longContext subsets stay 0.
    expect(shortOnly).toBeCloseTo(0.75, 5)
  })

  it('prices Grok fast models at fast-tier list rates, not full grok-4', () => {
    expect(normalizeModelForPricing('grok-4-1-fast-reasoning')).toBe('grok-4-1-fast-reasoning')
    expect(normalizeModelForPricing('grok-4-fast')).toBe('grok-4-1-fast-reasoning')
    expect(resolveCopilotTokenRates('grok-4-1-fast-reasoning')).toMatchObject({
      input: 0.2,
      output: 0.5
    })
    expect(resolveCopilotTokenRates('grok-4-fast')).toMatchObject({ input: 0.2, output: 0.5 })
    expect(normalizeModelForPricing('grok-4.7')).toBeNull()
  })

  it('does not inherit parent Codex GPT rates for unlisted mini and nano siblings', () => {
    expect(normalizeModelForPricing('gpt-5.2-mini')).toBeNull()
    expect(normalizeModelForPricing('gpt-5.2-nano')).toBeNull()
    expect(normalizeModelForPricing('gpt-5.3-mini')).toBeNull()
    expect(resolveCopilotTokenRates('gpt-5.2-mini')).toBeNull()
    expect(normalizeModelForPricing('gpt-5.2-high')).toBe('gpt-5.2')
    expect(normalizeModelForPricing('gpt-5.4-mini')).toBe('gpt-5.4-mini')
    expect(normalizeModelForPricing('gpt-5-codex')).toBe('gpt-5')
    expect(normalizeModelForPricing('gpt-5-codex-high')).toBe('gpt-5')
    expect(normalizeModelForPricing('gpt-5-codex-2025-09-15')).toBe('gpt-5')
    expect(resolveCopilotTokenRates('gpt-5-codex')).toMatchObject({ input: 1.25, output: 10 })
  })

  it('does not guess gemini-4-neon or over-price gpt-5.1-codex-mini via codex prefix', () => {
    expect(normalizeModelForPricing('gemini-4-neon')).toBeNull()
    expect(normalizeModelForPricing('gpt-5.1-codex-mini')).toBe('gpt-5.1-codex-mini')
    const miniRates = resolveCopilotTokenRates('gpt-5.1-codex-mini')
    const codexRates = resolveCopilotTokenRates('gpt-5.1-codex')
    expect(miniRates?.input).toBe(0.25)
    expect(codexRates?.input).toBe(1.25)
  })

  it('covers common Copilot OpenAI, Gemini, and Grok code models', () => {
    expect(resolveCopilotTokenRates('gpt-4.1')).not.toBeNull()
    expect(resolveCopilotTokenRates('gpt-4o')).not.toBeNull()
    expect(resolveCopilotTokenRates('gpt-5-mini')).not.toBeNull()
    expect(resolveCopilotTokenRates('o4-mini')).not.toBeNull()
    expect(resolveCopilotTokenRates('grok-code-fast-1')).not.toBeNull()
    expect(resolveCopilotTokenRates('gemini-3-pro-preview')).not.toBeNull()
    expect(resolveCopilotTokenRates('gemini-3.1-pro')).not.toBeNull()
  })

  it('prices OpenAI and Gemini siblings at their own list rates, not parent prefixes', () => {
    expect(normalizeModelForPricing('gpt-4o-mini')).toBe('gpt-4o-mini')
    expect(resolveCopilotTokenRates('gpt-4o-mini')).toMatchObject({ input: 0.15, output: 0.6 })
    expect(normalizeModelForPricing('gpt-4.1-mini')).toBe('gpt-4.1-mini')
    expect(resolveCopilotTokenRates('gpt-4.1-mini')).toMatchObject({ input: 0.4, output: 1.6 })
    expect(normalizeModelForPricing('gpt-4.1-nano')).toBe('gpt-4.1-nano')
    expect(resolveCopilotTokenRates('gpt-4.1-nano')).toMatchObject({ input: 0.1, output: 0.4 })
    expect(normalizeModelForPricing('o3-mini')).toBe('o3-mini')
    expect(resolveCopilotTokenRates('o3-mini')).toMatchObject({ input: 1.1, output: 4.4 })
    expect(normalizeModelForPricing('o3-pro')).toBe('o3-pro')
    expect(resolveCopilotTokenRates('o3-pro')).toMatchObject({ input: 20, output: 80 })
    expect(normalizeModelForPricing('gemini-2.5-flash-lite')).toBe('gemini-2.5-flash-lite')
    expect(resolveCopilotTokenRates('gemini-2.5-flash-lite')).toMatchObject({
      input: 0.1,
      output: 0.4
    })
    expect(normalizeModelForPricing('gemini-2.0-flash-lite')).toBe('gemini-2.0-flash-lite')
    expect(resolveCopilotTokenRates('gemini-2.0-flash-lite')).toMatchObject({
      input: 0.075,
      output: 0.3
    })
    expect(normalizeModelForPricing('grok-3-fast')).toBe('grok-3-fast')
    expect(resolveCopilotTokenRates('grok-3-fast')).toMatchObject({ input: 5, output: 25 })
  })

  it('resolves dated snapshots of every listed key without guessing unlisted siblings', () => {
    expect(normalizeModelForPricing('gpt-4o-mini-2024-07-18')).toBe('gpt-4o-mini')
    expect(resolveCopilotTokenRates('gpt-4o-mini-2024-07-18')).toMatchObject({
      input: 0.15,
      output: 0.6
    })
    expect(normalizeModelForPricing('gpt-4o-2024-08-06')).toBe('gpt-4o')
    expect(normalizeModelForPricing('o3-mini-2025-01-31')).toBe('o3-mini')
    expect(normalizeModelForPricing('gpt-4.1-nano-2025-04-14')).toBe('gpt-4.1-nano')
    expect(normalizeModelForPricing('gpt-5.4-mini-2026-03-17-high')).toBe('gpt-5.4-mini')
    expect(normalizeModelForPricing('gpt-5.1-codex-max')).toBe('gpt-5.1-codex-max')
    expect(normalizeModelForPricing('gpt-5.1-codex-max-high')).toBe('gpt-5.1-codex-max')
    expect(normalizeModelForPricing('gpt-5.4 (high)')).toBe('gpt-5.4')
    expect(normalizeModelForPricing('gpt-4o-mini-search')).toBeNull()
    expect(normalizeModelForPricing('gpt-5.2-codex-mini')).toBeNull()
    expect(normalizeModelForPricing('grok-4-1-fast-preview')).toBeNull()
  })

  it('uses rechecked vendor list rates for o3 and grok-code-fast-1', () => {
    expect(resolveCopilotTokenRates('o3')).toMatchObject({
      input: 2,
      cachedInput: 0.5,
      output: 8
    })
    expect(resolveCopilotTokenRates('grok-code-fast-1')).toMatchObject({
      input: 0.2,
      cachedInput: 0.02,
      output: 1.5
    })
    expect(resolveCopilotTokenRates('gemini-3-pro-preview')).toMatchObject({
      input: 2,
      cachedInput: 0.2,
      output: 12
    })
  })

  it('bills Claude cache writes at cacheWrite list rates, not cache-read rates', () => {
    const cost = estimateCostUsd('claude-sonnet-4-5', {
      inputTokens: 1_000_000,
      cachedInputTokens: 1_000_000,
      cacheWriteTokens: 1_000_000,
      outputTokens: 0,
      longContextInputTokens: 0,
      longContextCachedInputTokens: 0,
      longContextCacheWriteTokens: 0,
      longContextOutputTokens: 0
    })
    expect(cost).toBeCloseTo(3.75, 3)
  })

  it('keeps short-request cache writes on base rates when mixed with long reads', () => {
    // Short write (100k) + long read (300k) must not bill the write at long-context rates.
    const shortOnly = estimateCostUsd('claude-sonnet-4-5', {
      inputTokens: 100_000,
      cachedInputTokens: 100_000,
      cacheWriteTokens: 100_000,
      outputTokens: 0,
      longContextInputTokens: 0,
      longContextCachedInputTokens: 0,
      longContextCacheWriteTokens: 0,
      longContextOutputTokens: 0
    })
    const longOnly = estimateCostUsd('claude-sonnet-4-5', {
      inputTokens: 300_000,
      cachedInputTokens: 300_000,
      cacheWriteTokens: 0,
      outputTokens: 0,
      longContextInputTokens: 300_000,
      longContextCachedInputTokens: 300_000,
      longContextCacheWriteTokens: 0,
      longContextOutputTokens: 0
    })
    const mixed = estimateCostUsd('claude-sonnet-4-5', {
      inputTokens: 400_000,
      cachedInputTokens: 400_000,
      cacheWriteTokens: 100_000,
      outputTokens: 0,
      longContextInputTokens: 300_000,
      longContextCachedInputTokens: 300_000,
      longContextCacheWriteTokens: 0,
      longContextOutputTokens: 0
    })
    expect(shortOnly).not.toBeNull()
    expect(longOnly).not.toBeNull()
    expect(mixed).toBeCloseTo((shortOnly ?? 0) + (longOnly ?? 0), 5)
  })
})
