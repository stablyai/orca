import type { CopilotUsageDailyAggregate } from './types'
import { resolveCopilotTokenRates, type CopilotTokenRates } from './copilot-model-pricing'

export type CopilotBillableTokens = Pick<
  CopilotUsageDailyAggregate,
  | 'inputTokens'
  | 'cachedInputTokens'
  | 'cacheWriteTokens'
  | 'outputTokens'
  | 'longContextInputTokens'
  | 'longContextCachedInputTokens'
  | 'longContextCacheWriteTokens'
  | 'longContextOutputTokens'
>

type BaseRates = Omit<CopilotTokenRates, 'longContext' | 'longContextThresholdTokens'>

function priceTokens(rates: BaseRates, tokens: CopilotBillableTokens): number {
  const inputTokens = Math.max(tokens.inputTokens, 0)
  const cacheWriteTokens = Math.min(
    Math.max(tokens.cacheWriteTokens, 0),
    Math.max(tokens.cachedInputTokens, 0),
    inputTokens
  )
  const cacheReadTokens = Math.min(
    Math.max(tokens.cachedInputTokens - cacheWriteTokens, 0),
    inputTokens - cacheWriteTokens
  )
  const nonCachedInputTokens = Math.max(inputTokens - cacheReadTokens - cacheWriteTokens, 0)
  return (
    nonCachedInputTokens * rates.input +
    cacheReadTokens * rates.cachedInput +
    cacheWriteTokens * rates.cacheWrite +
    Math.max(tokens.outputTokens, 0) * rates.output
  )
}

function subtractLongContext(
  tokens: CopilotBillableTokens,
  longContext: Pick<
    CopilotBillableTokens,
    'inputTokens' | 'cachedInputTokens' | 'cacheWriteTokens' | 'outputTokens'
  >
): CopilotBillableTokens {
  return {
    inputTokens: Math.max(tokens.inputTokens - longContext.inputTokens, 0),
    cachedInputTokens: Math.max(tokens.cachedInputTokens - longContext.cachedInputTokens, 0),
    cacheWriteTokens: Math.max(tokens.cacheWriteTokens - longContext.cacheWriteTokens, 0),
    outputTokens: Math.max(tokens.outputTokens - longContext.outputTokens, 0),
    longContextInputTokens: 0,
    longContextCachedInputTokens: 0,
    longContextCacheWriteTokens: 0,
    longContextOutputTokens: 0
  }
}

// API-equivalent USD from public list prices; never uses Copilot premium-request / nano_aiu fields.
export function estimateCostUsd(
  model: string | null,
  tokens: CopilotBillableTokens
): number | null {
  const rates = resolveCopilotTokenRates(model)
  if (!rates) {
    return null
  }
  if (!rates.longContext) {
    return priceTokens(rates, tokens) / 1_000_000
  }
  // Long-context subsets are classified per event before rollup; clamp so stale caches cannot over-bill.
  const longInput = Math.min(Math.max(tokens.longContextInputTokens, 0), tokens.inputTokens)
  const longCached = Math.min(
    Math.max(tokens.longContextCachedInputTokens, 0),
    tokens.cachedInputTokens,
    longInput
  )
  // Use the long-tier write subset — never promote short-request writes into long rates.
  const longWrite = Math.min(
    Math.max(tokens.longContextCacheWriteTokens, 0),
    Math.max(tokens.cacheWriteTokens, 0),
    longCached,
    longInput
  )
  const longOutput = Math.min(Math.max(tokens.longContextOutputTokens, 0), tokens.outputTokens)
  const longTokens: CopilotBillableTokens = {
    inputTokens: longInput,
    cachedInputTokens: longCached,
    cacheWriteTokens: longWrite,
    outputTokens: longOutput,
    longContextInputTokens: 0,
    longContextCachedInputTokens: 0,
    longContextCacheWriteTokens: 0,
    longContextOutputTokens: 0
  }
  return (
    (priceTokens(rates, subtractLongContext(tokens, longTokens)) +
      priceTokens(rates.longContext, longTokens)) /
    1_000_000
  )
}
