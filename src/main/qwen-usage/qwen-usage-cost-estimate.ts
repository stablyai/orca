import { MODEL_PRICING, normalizeModelForPricing } from './qwen-model-pricing'

/** Token totals needed to price a Qwen usage row at DashScope list rates. */
export type QwenBillableTokens = {
  inputTokens: number
  /** Subset of `inputTokens` reported as cache hits (`cachedTokens` in logs). */
  cachedInputTokens: number
  outputTokens: number
  /** Subset of `outputTokens`; when > 0 we prefer thinking-mode output rates if published. */
  reasoningOutputTokens: number
}

/**
 * Price input + cache + a single output bucket (USD per 1M token rates × raw counts).
 * Cached tokens are included in input; subtract them to avoid double-charging.
 */
function priceInputAndCache(
  rates: { input: number; cachedInput: number },
  inputTokens: number,
  cachedInputTokens: number
): number {
  const clampedCached = Math.min(Math.max(cachedInputTokens, 0), Math.max(inputTokens, 0))
  const nonCachedInputTokens = Math.max(inputTokens - clampedCached, 0)
  return nonCachedInputTokens * rates.input + clampedCached * rates.cachedInput
}

/**
 * Estimate API-equivalent USD cost for a model + token totals.
 * Returns null for unknown / empty models so callers can set `hasUnpricedModels`.
 *
 * When `thinkingOutput` is published and reasoning tokens are present, bill output in two
 * buckets so mixed thinking / non-thinking rollups are not overstated:
 * - nonReasoning = max(output - reasoning, 0) at the normal output rate
 * - reasoning = min(reasoning, output) at thinkingOutput
 */
export function estimateCostUsd(model: string | null, tokens: QwenBillableTokens): number | null {
  const normalized = normalizeModelForPricing(model)
  if (!normalized) {
    return null
  }
  const pricing = MODEL_PRICING[normalized]
  const safeOutput = Math.max(tokens.outputTokens, 0)
  // Clamp reasoning to the billed output total so over-reported CoT cannot inflate cost.
  const reasoningTokens = Math.min(Math.max(tokens.reasoningOutputTokens, 0), safeOutput)
  const nonReasoningTokens = Math.max(safeOutput - reasoningTokens, 0)

  const inputCost = priceInputAndCache(
    { input: pricing.input, cachedInput: pricing.cachedInput },
    tokens.inputTokens,
    tokens.cachedInputTokens
  )

  // Split only when a thinking-mode column exists; otherwise all output shares `pricing.output`.
  const thinkingRate = pricing.thinkingOutput
  const outputCost =
    thinkingRate !== undefined && reasoningTokens > 0
      ? nonReasoningTokens * pricing.output + reasoningTokens * thinkingRate
      : safeOutput * pricing.output

  return (inputCost + outputCost) / 1_000_000
}
