import {
  CODEX_FAST_LABEL,
  labelCodexModelForTier,
  LONG_CONTEXT_THRESHOLD_TOKENS,
  MODEL_PRICING,
  getCodexPriceFactors,
  normalizeModelForPricing,
  withoutFastLabel,
  type CodexTokenRates
} from './codex-model-pricing'

/** Long-context counts are subsets of the corresponding token totals. */
type CodexBillableTokens = {
  inputTokens: number
  cachedInputTokens: number
  cacheWriteTokens: number
  outputTokens: number
  longContextInputTokens: number
  longContextCachedInputTokens: number
  longContextCacheWriteTokens: number
  longContextOutputTokens: number
}

function priceTokens(
  rates: CodexTokenRates,
  factors: { cacheWrite: number; fast: number },
  inputTokens: number,
  cachedInputTokens: number,
  cacheWriteTokens: number,
  outputTokens: number
): number {
  const clampedCached = Math.min(Math.max(cachedInputTokens, 0), Math.max(inputTokens, 0))
  // Cached tokens are included in input; subtract them to avoid charging both rates.
  const nonCachedInputTokens = Math.max(inputTokens - clampedCached, 0)
  return (
    factors.fast *
    (nonCachedInputTokens * rates.input +
      cacheWriteTokens * rates.input * (factors.cacheWrite - 1) +
      clampedCached * rates.cachedInput +
      Math.max(outputTokens, 0) * rates.output)
  )
}

const pricingModelByName = new Map<string | null, string | null>()

/** Cached because reports price every daily row. */
function pricingModelOf(model: string | null): string | null {
  let pricingModel = pricingModelByName.get(model)
  if (pricingModel === undefined) {
    pricingModel = normalizeModelForPricing(model && withoutFastLabel(model))
    pricingModelByName.set(model, pricingModel)
  }
  return pricingModel
}

export function estimateCostUsd(model: string | null, tokens: CodexBillableTokens): number | null {
  const normalized = pricingModelOf(model)
  if (!normalized) {
    return null
  }
  const pricing = MODEL_PRICING[normalized]
  const { cacheWrite, fast, longContextFast } = getCodexPriceFactors(normalized)
  const isFast = model?.endsWith(CODEX_FAST_LABEL)
  const factors = { cacheWrite, fast: isFast ? fast : 1 }
  if (!pricing.longContext) {
    return (
      priceTokens(
        pricing,
        factors,
        tokens.inputTokens,
        tokens.cachedInputTokens,
        tokens.cacheWriteTokens,
        tokens.outputTokens
      ) / 1_000_000
    )
  }
  const longInput = Math.min(tokens.longContextInputTokens, tokens.inputTokens)
  const longCached = Math.min(tokens.longContextCachedInputTokens, tokens.cachedInputTokens)
  const longCacheWrite = Math.min(tokens.longContextCacheWriteTokens, tokens.cacheWriteTokens)
  const longOutput = Math.min(tokens.longContextOutputTokens, tokens.outputTokens)
  return (
    (priceTokens(
      pricing,
      factors,
      tokens.inputTokens - longInput,
      tokens.cachedInputTokens - longCached,
      tokens.cacheWriteTokens - longCacheWrite,
      tokens.outputTokens - longOutput
    ) +
      priceTokens(
        pricing.longContext,
        { cacheWrite, fast: isFast ? longContextFast : 1 },
        longInput,
        longCached,
        longCacheWrite,
        longOutput
      )) /
    1_000_000
  )
}

export function estimateCodexRequestCostUsd(request: {
  model: string
  serviceTier: string | null | undefined
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
}): number | null {
  const { model, serviceTier, inputTokens, cachedInputTokens, outputTokens } = request
  const long = inputTokens > LONG_CONTEXT_THRESHOLD_TOKENS
  return estimateCostUsd(labelCodexModelForTier(model, serviceTier), {
    inputTokens,
    cachedInputTokens,
    cacheWriteTokens: 0,
    outputTokens,
    longContextInputTokens: long ? inputTokens : 0,
    longContextCachedInputTokens: long ? cachedInputTokens : 0,
    longContextCacheWriteTokens: 0,
    longContextOutputTokens: long ? outputTokens : 0
  })
}
