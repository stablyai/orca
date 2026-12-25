// Context facts replace their namesake on the open/newest turn; readers use the newest row carrying each part.

import { clipAtWord } from '../../text/surrogate-safe-text-slice'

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
export const MAX_CONTEXT_CATEGORY_CHILDREN = 8
export const MAX_CONTEXT_CHILDREN_TOTAL = 40
export const MAX_CONTEXT_CHILD_NAME_CHARS = 64

/** One entry inside a category, e.g. a single tool or memory file. */
export type AgentSessionContextUsageChild = {
  /** Only where it has a stable meaning a client can translate. */
  id?: string
  name: string
  tokens: number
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
  /** Largest first. Writers bound them with `boundContextCategories`. */
  children?: AgentSessionContextUsageChild[]
  /** What bounding cut from `children`; never present without them. */
  childrenRest?: { count: number; tokens: number }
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
  /** The total is measured, but the categories are estimates scaled to it. */
  breakdownEstimated?: true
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

/** How the main thread's newest model request split its input. A placeholder zero, a bill summed over
 *  several requests or a whole turn's usage is no measurement. */
export type AgentSessionContextLastRequest =
  | {
      kind: 'measured'
      cacheReadTokens: number
      /** Uncached input plus cache writes. */
      freshInputTokens: number
      capturedAt: number
    }
  /** Voids an older split on the same row, which absence would keep. */
  | { kind: 'unknown'; capturedAt: number }

/** Context facts on a turn row. An absent part says nothing, so an agent that measures `lastRequest`
 *  writes it with every `used`. */
export type AgentSessionContextUsage = {
  window?: AgentSessionContextWindow
  used?: AgentSessionContextUsed
  lastRequest?: AgentSessionContextLastRequest
}

/** The only way to void a reading: a report may later replace `used` alone, so the split needs its own mark. */
export function contextUsageReset(
  at: number
): Required<Pick<AgentSessionContextUsage, 'used' | 'lastRequest'>> {
  return {
    used: { kind: 'unknown', capturedAt: at },
    lastRequest: { kind: 'unknown', capturedAt: at }
  }
}

/** Children may exceed their category by this share, for rounding, before they stop describing it. */
const MAX_CHILDREN_OVERSHOOT = 0.05

function isTokenCount(value: number): boolean {
  return Number.isFinite(value) && value >= 0
}

function boundedId(id: string | undefined): { id?: string } {
  return id && id.length <= MAX_CONTEXT_CATEGORY_ID_CHARS ? { id } : {}
}

function boundCategoryChildren(
  category: AgentSessionContextUsageCategory,
  name: string
): Pick<AgentSessionContextUsageCategory, 'children' | 'childrenRest'> {
  const children = (category.children ?? [])
    .flatMap((child): AgentSessionContextUsageChild[] => {
      const childName = clipAtWord(child.name, MAX_CONTEXT_CHILD_NAME_CHARS)
      return childName && isTokenCount(child.tokens) && child.tokens > 0
        ? [{ ...boundedId(child.id), name: childName, tokens: child.tokens }]
        : []
    })
    .sort((left, right) => right.tokens - left.tokens)
  const { count = 0, tokens = 0 } = category.childrenRest ?? {}
  const rest =
    isTokenCount(count) && count > 0 && isTokenCount(tokens)
      ? { count, tokens }
      : { count: 0, tokens: 0 }
  const [only] = children
  if (!only) {
    return {}
  }
  const restatesCategory =
    only.name.toLowerCase() === name.toLowerCase() ||
    (only.id !== undefined && only.id === category.id)
  if (children.length === 1 && rest.count === 0 && restatesCategory) {
    return {}
  }
  const sum = children.reduce((total, child) => total + child.tokens, rest.tokens)
  if (sum > category.tokens * (1 + MAX_CHILDREN_OVERSHOOT)) {
    return {}
  }
  for (const cut of children.splice(MAX_CONTEXT_CATEGORY_CHILDREN)) {
    rest.count += 1
    rest.tokens += cut.tokens
  }
  return { children, ...(rest.count > 0 ? { childrenRest: rest } : {}) }
}

/** Folds the smallest children into their category's rest until the whole report fits. */
function boundChildrenTotal(categories: AgentSessionContextUsageCategory[]): void {
  let total = categories.reduce((sum, { children }) => sum + (children?.length ?? 0), 0)
  for (; total > MAX_CONTEXT_CHILDREN_TOTAL; total -= 1) {
    let smallest: AgentSessionContextUsageCategory | undefined
    for (const category of categories) {
      const tokens = category.children?.at(-1)?.tokens
      if (tokens !== undefined && tokens <= (smallest?.children?.at(-1)?.tokens ?? Infinity)) {
        smallest = category
      }
    }
    const cut = smallest?.children?.pop()
    if (!smallest || !cut) {
      return
    }
    if (smallest.children?.length === 0) {
      delete smallest.children
      delete smallest.childrenRest
      continue
    }
    const { count, tokens } = smallest.childrenRest ?? { count: 0, tokens: 0 }
    smallest.childrenRest = { count: count + 1, tokens: tokens + cut.tokens }
  }
}

/** Fits a breakdown to the schema, which would otherwise drop the whole reading. Every writer of
 *  `children` passes through here. */
export function boundContextCategories(
  categories: readonly AgentSessionContextUsageCategory[]
): AgentSessionContextUsageCategory[] {
  const bounded = categories
    .flatMap((category): AgentSessionContextUsageCategory[] => {
      const name = clipAtWord(category.name, MAX_CONTEXT_CATEGORY_NAME_CHARS)
      return name && isTokenCount(category.tokens)
        ? [
            {
              ...boundedId(category.id),
              name,
              tokens: category.tokens,
              ...(category.deferred ? { deferred: true } : {}),
              ...boundCategoryChildren(category, name)
            }
          ]
        : []
    })
    .slice(0, MAX_CONTEXT_CATEGORIES)
  boundChildrenTotal(bounded)
  return bounded
}

function sameCategory(
  left: AgentSessionContextUsageCategory,
  right: AgentSessionContextUsageCategory | undefined
): boolean {
  return (
    left.id === right?.id &&
    left.name === right?.name &&
    left.tokens === right.tokens &&
    left.deferred === right.deferred &&
    left.childrenRest?.count === right.childrenRest?.count &&
    left.childrenRest?.tokens === right.childrenRest?.tokens &&
    left.children?.length === right.children?.length &&
    (left.children ?? []).every((child, index) => {
      const other = right.children?.[index]
      return child.id === other?.id && child.name === other?.name && child.tokens === other.tokens
    })
  )
}

function sameLastRequest(
  left: AgentSessionContextLastRequest | undefined,
  right: AgentSessionContextLastRequest | undefined,
  includeCapturedAt: boolean
): boolean {
  if (left === right) {
    return true
  }
  if (!left || !right || (includeCapturedAt && left.capturedAt !== right.capturedAt)) {
    return false
  }
  return left.kind === 'measured' && right.kind === 'measured'
    ? left.cacheReadTokens === right.cacheReadTokens &&
        left.freshInputTokens === right.freshInputTokens
    : left.kind === right.kind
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
      left.breakdownEstimated === right.breakdownEstimated &&
      left.categories.length === right.categories.length &&
      left.categories.every((category, index) => sameCategory(category, right.categories[index]))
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
    sameLastRequest(left.lastRequest, right.lastRequest, true)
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
    sameLastRequest(left.lastRequest, right.lastRequest, false)
  )
}
