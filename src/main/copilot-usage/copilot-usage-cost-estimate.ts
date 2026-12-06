import type { CopilotUsageDailyAggregate } from './types'
import { resolveCopilotTokenRates } from './copilot-model-pricing'

export type CopilotBillableTokens = Pick<
  CopilotUsageDailyAggregate,
  'inputTokens' | 'cachedInputTokens' | 'cacheWriteTokens' | 'outputTokens'
>

function priceTokens(
  rates: NonNullable<ReturnType<typeof resolveCopilotTokenRates>>,
  tokens: CopilotBillableTokens
): number {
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

// API-equivalent USD from public list prices; never uses Copilot premium-request / nano_aiu fields.
export function estimateCostUsd(
  model: string | null,
  tokens: CopilotBillableTokens
): number | null {
  const rates = resolveCopilotTokenRates(model)
  if (!rates) {
    return null
  }
  return priceTokens(rates, tokens) / 1_000_000
}
