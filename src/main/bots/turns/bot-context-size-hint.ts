// Lightweight periodic hint when a bot chat's context crosses 100K+ token thresholds so the bot
// knows when to hand off or start a fresh chat instead of burning cache reads on long Home Chats.
import {
  contextTokensFromUsage,
  type AgentSessionContextUsage
} from '#shared/agent-session/conversation-context/agent-session-context-usage'
import type { BotTurnNote } from '../items/bot-idle-items-note'

export const BOT_CONTEXT_HINT_THRESHOLD_TOKENS = 100_000
export const BOT_CONTEXT_HINT_STEP_TOKENS = 50_000
const CONTEXT_HINT_MEMO_MAX = 500

/** Current estimated/reported context tokens from an in-memory context reading; null when unknown. */
export function extractContextTokens(
  usage: AgentSessionContextUsage | null | undefined
): number | null {
  const fact = usage?.used
  if (!fact) {
    return null
  }
  if (fact.kind === 'report') {
    return Number.isFinite(fact.usedTokens) && fact.usedTokens > 0 ? fact.usedTokens : null
  }
  if (fact.kind === 'estimate') {
    const tokens = contextTokensFromUsage(fact.usage)
    return Number.isFinite(tokens) && tokens > 0 ? tokens : null
  }
  return null
}

/** Emits a single one-line context-size hint whenever `contextTokens` enters a new 50K bucket >= 100K. */
export function botContextSizeHint(
  memo: Map<string, number>,
  sessionId: string,
  contextTokens: number | null | undefined
): BotTurnNote | null {
  if (
    contextTokens === null ||
    contextTokens === undefined ||
    !Number.isFinite(contextTokens) ||
    contextTokens < BOT_CONTEXT_HINT_THRESHOLD_TOKENS
  ) {
    memo.delete(sessionId)
    return null
  }
  const bucket =
    Math.floor(contextTokens / BOT_CONTEXT_HINT_STEP_TOKENS) * BOT_CONTEXT_HINT_STEP_TOKENS
  const previous = memo.get(sessionId)
  if (previous !== undefined && previous >= bucket) {
    return null
  }
  const approxK = Math.round(contextTokens / 1_000)
  return {
    text: `[Orca: this chat is ~${approxK}K tokens; hand off or start a fresh chat if it gets long.]`,
    given: () => {
      memo.delete(sessionId)
      memo.set(sessionId, bucket)
      if (memo.size > CONTEXT_HINT_MEMO_MAX) {
        memo.delete(memo.keys().next().value ?? '')
      }
    },
    unsay: () => {
      if (previous === undefined) {
        memo.delete(sessionId)
      } else {
        memo.set(sessionId, previous)
      }
      return undefined
    }
  }
}
