// Context facts replace their namesake on the open/newest turn; readers use the newest row carrying each part.

/** The API's accounting on one assistant response. */
export type AgentSessionTokenUsage = {
  inputTokens: number
  cacheCreationInputTokens: number
  cacheReadInputTokens: number
  outputTokens: number
}

/** Everything the model read on that request, which is what fills the window. */
export function contextTokensFromUsage(usage: AgentSessionTokenUsage): number {
  return usage.inputTokens + usage.cacheCreationInputTokens + usage.cacheReadInputTokens
}

/** Longest model id a fact records; a longer one is not a model id. */
export const MAX_CONTEXT_MODEL_ID_CHARS = 256
export const MAX_CONTEXT_CATEGORIES = 64
export const MAX_CONTEXT_CATEGORY_NAME_CHARS = 80
export const MAX_CONTEXT_CATEGORY_ID_CHARS = 32
export const MAX_COST_CURRENCY_CHARS = 12

export type AgentSessionBillingKind = 'api_key' | 'subscription' | 'unknown'

/** Running session spend and request/cache counters updated across tool loops. */
export type AgentSessionLiveSpend = {
  /** Cumulative session cost in USD when reported by the provider; null when pricing is unavailable. */
  costUsd: number | null
  currency?: string
  /** Number of model requests / steps observed in this session. */
  requestCount: number
  cacheReadTokens: number
  cacheWriteTokens: number
  inputTokens: number
  outputTokens: number
  billingKind: AgentSessionBillingKind
  costUnavailable?: boolean
  capturedAt: number
}

/** One row of the provider's breakdown, as it names and counts it. */
export type AgentSessionContextUsageCategory = {
  /** Stable row id, e.g. `messages`; absent from older providers, and new values may appear. */
  id?: string
  /** Display name as the provider renders it, e.g. `Messages`. */
  name: string
  tokens: number
  /** Listed for awareness but loaded on demand, so outside the used count. */
  deferred?: true
}

/** The provider's own `/context` answer. */
export type AgentSessionContextReport = {
  /** Model the report was measured for. */
  model: string
  usedTokens: number
  windowTokens: number
  /** The provider's rounding, unclamped: an over-limit session reads above 100. */
  percentage: number
  /** Where the provider compacts on its own, when auto-compaction is on. */
  autoCompactAtTokens?: number
  categories: AgentSessionContextUsageCategory[]
  capturedAt: number
}

/** The main thread's window. After a model change the writer holds estimates until a new one lands. */
export type AgentSessionContextWindow = {
  tokens: number
  capturedAt: number
}

/** How much of the window is in use, as last learned. */
export type AgentSessionContextUsed =
  | ({ kind: 'report' } & AgentSessionContextReport)
  /** The newest main-thread response, whatever its blocks: its input is the
   *  live context size. A subagent's measures its own window. */
  | { kind: 'estimate'; usage: AgentSessionTokenUsage; capturedAt: number }
  /** The provider states only the share of its window in use, e.g. Kiro. */
  | { kind: 'percentage'; percentage: number; capturedAt: number }
  /** Compaction, a conversation reset or a model change: unknown until a response or report restates it. */
  | { kind: 'unknown'; capturedAt: number }

/** Context facts on a turn row. An absent part says nothing. */
export type AgentSessionContextUsage = {
  window?: AgentSessionContextWindow
  used?: AgentSessionContextUsed
  sessionSpend?: AgentSessionLiveSpend
  /** Usage accrued without a readable baseline. Older totals cannot safely resume. */
  sessionSpendGap?: true
}

export function restorableSessionSpend(
  usage?: AgentSessionContextUsage
): AgentSessionLiveSpend | null | undefined {
  return usage?.sessionSpendGap ? null : usage?.sessionSpend
}

function sameSessionSpend(
  left: AgentSessionLiveSpend | undefined,
  right: AgentSessionLiveSpend | undefined,
  includeCapturedAt: boolean
): boolean {
  if (left === right) {
    return true
  }
  if (!left || !right) {
    return false
  }
  return (
    left.costUsd === right.costUsd &&
    left.currency === right.currency &&
    left.requestCount === right.requestCount &&
    left.cacheReadTokens === right.cacheReadTokens &&
    left.cacheWriteTokens === right.cacheWriteTokens &&
    left.inputTokens === right.inputTokens &&
    left.outputTokens === right.outputTokens &&
    left.billingKind === right.billingKind &&
    left.costUnavailable === right.costUnavailable &&
    (!includeCapturedAt || left.capturedAt === right.capturedAt)
  )
}

function sameContextUsed(
  left: AgentSessionContextUsed | undefined,
  right: AgentSessionContextUsed | undefined,
  includeCapturedAt: boolean
): boolean {
  if (left === right) {
    return true
  }
  if (
    !left ||
    !right ||
    left.kind !== right.kind ||
    (includeCapturedAt && left.capturedAt !== right.capturedAt)
  ) {
    return false
  }
  if (left.kind === 'unknown') {
    return true
  }
  if (left.kind === 'estimate' && right.kind === 'estimate') {
    return (
      left.usage.inputTokens === right.usage.inputTokens &&
      left.usage.cacheCreationInputTokens === right.usage.cacheCreationInputTokens &&
      left.usage.cacheReadInputTokens === right.usage.cacheReadInputTokens &&
      left.usage.outputTokens === right.usage.outputTokens
    )
  }
  if (left.kind === 'percentage' && right.kind === 'percentage') {
    return left.percentage === right.percentage
  }
  if (left.kind === 'report' && right.kind === 'report') {
    return (
      left.model === right.model &&
      left.usedTokens === right.usedTokens &&
      left.windowTokens === right.windowTokens &&
      left.percentage === right.percentage &&
      left.autoCompactAtTokens === right.autoCompactAtTokens &&
      left.categories.length === right.categories.length &&
      left.categories.every(
        (category, index) =>
          category.id === right.categories[index]?.id &&
          category.name === right.categories[index]?.name &&
          category.tokens === right.categories[index]?.tokens &&
          category.deferred === right.categories[index]?.deferred
      )
    )
  }
  return false
}

export function sameAgentSessionContextUsage(
  left: AgentSessionContextUsage | null | undefined,
  right: AgentSessionContextUsage | null | undefined
): boolean {
  if (left === right) {
    return true
  }
  if (!left || !right) {
    return false
  }
  return (
    left.window?.tokens === right.window?.tokens &&
    left.window?.capturedAt === right.window?.capturedAt &&
    sameContextUsed(left.used, right.used, true) &&
    left.sessionSpendGap === right.sessionSpendGap &&
    sameSessionSpend(left.sessionSpend, right.sessionSpend, true)
  )
}

/** Compares context usage measurements ignoring capture timestamps, for throttle deduplication. */
export function sameAgentSessionContextUsageFacts(
  left: AgentSessionContextUsage | null | undefined,
  right: AgentSessionContextUsage | null | undefined
): boolean {
  if (left === right) {
    return true
  }
  if (!left || !right) {
    return false
  }
  return (
    left.window?.tokens === right.window?.tokens &&
    sameContextUsed(left.used, right.used, false) &&
    left.sessionSpendGap === right.sessionSpendGap &&
    sameSessionSpend(left.sessionSpend, right.sessionSpend, false)
  )
}
