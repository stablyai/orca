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

/** Mutually exclusive token totals accumulated across one or more main-thread turns. */
export type AgentSessionCumulativeSpend = {
  /** Sum of non-overlapping turn tokens: uncached input + cache write + cache read + output. */
  totalTokens: number
  /** Uncached input tokens across counted turns. */
  inputTokens: number
  /** Model output tokens across counted turns. */
  outputTokens: number
  /** Cache read input tokens across counted turns. */
  cacheReadInputTokens: number
  /** Cache creation input tokens across counted turns. */
  cacheCreationInputTokens: number
  /** Number of main-thread turns with provider token breakdowns included in the total. */
  turnsCounted: number
}

/** Whole-journal settled spend snapshot so session totals survive transcript trimming and pagination. */
export type AgentSessionJournalSpend = {
  settled: AgentSessionCumulativeSpend | null
  /** Highest journal sequence among settled root turns included in `settled`. */
  settledThroughSequence: number
  /** Turn IDs of settled root turns whose spend is included in `settled`. */
  countedTurnIds?: readonly string[]
}

function positiveTokenCount(value: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/** Sums mutually exclusive billing fields across distinct API responses within a turn. */
export function sumAgentSessionTokenUsages(
  usages: Iterable<AgentSessionTokenUsage>
): AgentSessionTokenUsage {
  let inputTokens = 0
  let cacheCreationInputTokens = 0
  let cacheReadInputTokens = 0
  let outputTokens = 0
  for (const usage of usages) {
    inputTokens += positiveTokenCount(usage.inputTokens)
    cacheCreationInputTokens += positiveTokenCount(usage.cacheCreationInputTokens)
    cacheReadInputTokens += positiveTokenCount(usage.cacheReadInputTokens)
    outputTokens += positiveTokenCount(usage.outputTokens)
  }
  return { inputTokens, cacheCreationInputTokens, cacheReadInputTokens, outputTokens }
}

/**
 * Reads persisted per-turn billed spend. Prefers dedicated `turnSpend` (accumulated across
 * multi-response turns and immune to context report overwrites), falling back to legacy
 * `used.kind === 'estimate'` snapshots that carry output or cache billing fields.
 */
export function readBillableTurnSpend(
  usage: AgentSessionContextUsage | null | undefined
): AgentSessionTokenUsage | null {
  const dedicated = usage?.turnSpend
  if (dedicated) {
    const normalized = sumAgentSessionTokenUsages([dedicated])
    if (contextTokensFromUsage(normalized) + normalized.outputTokens > 0) {
      return normalized
    }
  }
  const used = usage?.used
  if (!used || used.kind !== 'estimate') {
    return null
  }
  const normalized = sumAgentSessionTokenUsages([used.usage])
  if (
    normalized.outputTokens === 0 &&
    normalized.cacheCreationInputTokens === 0 &&
    normalized.cacheReadInputTokens === 0
  ) {
    return null
  }
  return normalized
}

/** Longest model id a fact records; a longer one is not a model id. */
export const MAX_CONTEXT_MODEL_ID_CHARS = 256
export const MAX_CONTEXT_CATEGORIES = 64
export const MAX_CONTEXT_CATEGORY_NAME_CHARS = 80

/** One row of the provider's breakdown, as it names and counts it. */
export type AgentSessionContextUsageCategory = {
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
  /** Accumulated billed token spend across all root model responses in this turn.
   *  Stored independently from `used` so context reports and resets never erase turn spend. */
  turnSpend?: AgentSessionTokenUsage
  /** Capture timestamp of `turnSpend` itself, independent of `window` or `/context` reports. */
  turnSpendCapturedAt?: number
}

function sameTokenUsage(
  left: AgentSessionTokenUsage | undefined,
  right: AgentSessionTokenUsage | undefined
): boolean {
  if (left === right) {
    return true
  }
  if (!left || !right) {
    return false
  }
  return (
    left.inputTokens === right.inputTokens &&
    left.cacheCreationInputTokens === right.cacheCreationInputTokens &&
    left.cacheReadInputTokens === right.cacheReadInputTokens &&
    left.outputTokens === right.outputTokens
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
    sameTokenUsage(left.turnSpend, right.turnSpend) &&
    left.turnSpendCapturedAt === right.turnSpendCapturedAt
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
    sameTokenUsage(left.turnSpend, right.turnSpend)
  )
}
