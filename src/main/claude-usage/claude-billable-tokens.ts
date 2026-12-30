import type { ClaudeUsageTokenTotals } from './types'

export type ClaudeBillableTokens = ClaudeUsageTokenTotals & {
  /** Subset from requests over the long-context threshold. */
  longContext?: ClaudeUsageTokenTotals
}

export function totalClaudeTokens(
  tokens: Pick<
    ClaudeUsageTokenTotals,
    'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'
  >
): number {
  return tokens.inputTokens + tokens.outputTokens + tokens.cacheReadTokens + tokens.cacheWriteTokens
}

export function addTokenTotals(
  left: ClaudeUsageTokenTotals,
  right: ClaudeUsageTokenTotals,
  sign: 1 | -1 = 1
): ClaudeUsageTokenTotals {
  return {
    inputTokens: left.inputTokens + sign * right.inputTokens,
    outputTokens: left.outputTokens + sign * right.outputTokens,
    cacheReadTokens: left.cacheReadTokens + sign * right.cacheReadTokens,
    cacheWriteTokens: left.cacheWriteTokens + sign * right.cacheWriteTokens,
    cacheWrite1hTokens: left.cacheWrite1hTokens + sign * right.cacheWrite1hTokens
  }
}

export function minTokenTotals(
  left: ClaudeUsageTokenTotals,
  right: ClaudeUsageTokenTotals
): ClaudeUsageTokenTotals {
  return {
    inputTokens: Math.min(left.inputTokens, right.inputTokens),
    outputTokens: Math.min(left.outputTokens, right.outputTokens),
    cacheReadTokens: Math.min(left.cacheReadTokens, right.cacheReadTokens),
    cacheWriteTokens: Math.min(left.cacheWriteTokens, right.cacheWriteTokens),
    cacheWrite1hTokens: Math.min(left.cacheWrite1hTokens, right.cacheWrite1hTokens)
  }
}

export function cloneTokenTotals(tokens: ClaudeUsageTokenTotals): ClaudeUsageTokenTotals {
  return {
    inputTokens: tokens.inputTokens,
    outputTokens: tokens.outputTokens,
    cacheReadTokens: tokens.cacheReadTokens,
    cacheWriteTokens: tokens.cacheWriteTokens,
    cacheWrite1hTokens: tokens.cacheWrite1hTokens
  } satisfies Record<keyof ClaudeUsageTokenTotals, unknown> & ClaudeUsageTokenTotals
}

export function addBillableTokens(
  left: ClaudeBillableTokens,
  right: ClaudeBillableTokens
): ClaudeBillableTokens {
  const longContext =
    left.longContext && right.longContext
      ? addTokenTotals(left.longContext, right.longContext)
      : (left.longContext ?? right.longContext)
  return {
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    cacheReadTokens: left.cacheReadTokens + right.cacheReadTokens,
    cacheWriteTokens: left.cacheWriteTokens + right.cacheWriteTokens,
    cacheWrite1hTokens: left.cacheWrite1hTokens + right.cacheWrite1hTokens,
    longContext
  }
}

export const NO_TOKENS: Readonly<ClaudeUsageTokenTotals> = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  cacheWrite1hTokens: 0
}

export function addLongContext(
  target: ClaudeBillableTokens,
  share: ClaudeUsageTokenTotals | undefined,
  sign: 1 | -1 = 1
): void {
  if (!share) {
    return
  }
  const next = addTokenTotals(target.longContext ?? NO_TOKENS, share, sign)
  target.longContext =
    next.inputTokens === 0 &&
    next.outputTokens === 0 &&
    next.cacheReadTokens === 0 &&
    next.cacheWriteTokens === 0 &&
    next.cacheWrite1hTokens === 0
      ? undefined
      : next
}
