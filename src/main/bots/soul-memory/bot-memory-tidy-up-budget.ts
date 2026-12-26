// Byte-budget rules for bot memory tidy-up: prompt guidance and growth refusal.
import { BOT_MEMORY_INDEX_LINE_CAP, countBotMemoryLines } from '#shared/bot-memory-lines'
import { botFailure, botFailureEnglish } from '#shared/bots/core/bot-failure-copy'
import {
  botMemoryUtf8Bytes,
  isValidBotMemoryBudgetBytes
} from '#shared/bots/soul-memory/bot-memory-budget'

export function tidyUpBudgetFailure(budgetBytes: number): string {
  return botFailureEnglish(botFailure('tidyUpOverBudget', { max: budgetBytes }))
}

export function resolvedMemoryBudget(budgetBytes: number | null | undefined): number | null {
  return isValidBotMemoryBudgetBytes(budgetBytes) ? budgetBytes : null
}

/** Refuses only growth past the budget: already-over files that do not grow still succeed. */
export function memoryBudgetRefusal(
  before: string,
  after: string,
  budgetBytes: number | null | undefined
): string | null {
  const budget = resolvedMemoryBudget(budgetBytes)
  if (budget === null) {
    return null
  }
  const afterBytes = botMemoryUtf8Bytes(after)
  return afterBytes > budget && afterBytes > botMemoryUtf8Bytes(before)
    ? tidyUpBudgetFailure(budget)
    : null
}

/** Checks the line cap first, then the optional UTF-8 byte budget on the rendered MEMORY.md. */
export function tidyUpSizeRefusal(
  before: string,
  next: string,
  budgetBytes: number | null | undefined,
  refuseEqualOverLineCap: boolean
): string | null {
  const lines = countBotMemoryLines(next)
  const beforeLines = countBotMemoryLines(before)
  if (
    lines > BOT_MEMORY_INDEX_LINE_CAP &&
    (refuseEqualOverLineCap ? lines >= beforeLines : lines > beforeLines)
  ) {
    return botFailureEnglish(botFailure('tidyUpTooLong', { max: BOT_MEMORY_INDEX_LINE_CAP }))
  }
  return memoryBudgetRefusal(before, next, budgetBytes)
}

export function tidyUpBudgetPromptLines(
  budgetBytes: number | null | undefined,
  memoryBytes: number
): string[] {
  const budget = resolvedMemoryBudget(budgetBytes)
  if (budget === null) {
    return []
  }
  return [
    `- This bot's MEMORY.md has a UTF-8 byte budget of ${budget} bytes (currently ${memoryBytes} bytes, including " · from: " source marks). Work toward it by moving verbose details into topic files (word for word) and merging duplicates; never drop or truncate a fact without keeping it in a topic file or memory/archive.md.`
  ]
}
