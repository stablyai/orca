import type { BotBudgetTokenCounts } from '../../../shared/bots/bot-daily-budget'
import { requireBotBudgetAmount } from '../../../shared/bots/bot-budget-calendar'
import {
  estimateCostUsd as claudeCost,
  longContextTurnTokens
} from '../../claude-usage/claude-model-pricing'
import { estimateCostUsd as codexCost } from '../../codex-usage/codex-usage-cost-estimate'
import { LONG_CONTEXT_THRESHOLD_TOKENS } from '../../codex-usage/codex-model-pricing'

export function validateBotBudgetTokens(tokens: BotBudgetTokenCounts): void {
  for (const value of Object.values(tokens)) {
    requireBotBudgetAmount(value, true)
  }
  if (tokens.cacheWrite1h > tokens.cacheWrite) {
    throw new Error('One-hour cache writes exceed total cache writes')
  }
}

export function priceBotBudgetTokens(
  provider: 'claude' | 'codex',
  model: string | null,
  tokens: BotBudgetTokenCounts
): number | null {
  validateBotBudgetTokens(tokens)
  let usd: number | null
  if (provider === 'claude') {
    const counts = {
      inputTokens: tokens.input,
      outputTokens: tokens.output,
      cacheReadTokens: tokens.cachedInput,
      cacheWriteTokens: tokens.cacheWrite,
      cacheWrite1hTokens: tokens.cacheWrite1h
    }
    usd = claudeCost(model, { ...counts, longContext: longContextTurnTokens(model, counts) })
  } else {
    if (tokens.cachedInput > tokens.input) {
      throw new Error('Cached Codex input exceeds total input')
    }
    const long = tokens.input > LONG_CONTEXT_THRESHOLD_TOKENS
    usd = codexCost(model, {
      inputTokens: tokens.input,
      cachedInputTokens: tokens.cachedInput,
      cacheWriteTokens: tokens.cacheWrite,
      outputTokens: tokens.output,
      longContextInputTokens: long ? tokens.input : 0,
      longContextCachedInputTokens: long ? tokens.cachedInput : 0,
      longContextCacheWriteTokens: long ? tokens.cacheWrite : 0,
      longContextOutputTokens: long ? tokens.output : 0
    })
  }
  if (usd === null) {
    return null
  }
  const value = Math.ceil(usd * 1_000_000)
  requireBotBudgetAmount(value, true)
  return value
}
