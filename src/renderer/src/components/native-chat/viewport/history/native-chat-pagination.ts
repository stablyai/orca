import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { resolveNativeChatTranscriptAgent } from '../../../../../../shared/native-chat/native-chat-agent-support'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'

export const NATIVE_CHAT_INITIAL_LIMIT = 300
export const NATIVE_CHAT_PAGE = 200

/** Only applied moves history older; superseded belongs to a newer read generation. */
export type NativeChatOlderPageResult =
  | 'applied'
  | 'exhausted'
  | 'unchanged'
  | 'failed'
  | 'superseded'

export function nextNativeChatLimit(currentLimit: number): number {
  return currentLimit + NATIVE_CHAT_PAGE
}

/** A full window may have older rows; a short read proves exhaustion. */
export function hasMoreNativeChatHistory(returnedCount: number, requestedLimit: number): boolean {
  return returnedCount >= requestedLimit
}

/** Rows on screen: the base plus the live rows past it, which overlap. */
export function nativeChatHeldRowCount(
  base: readonly NativeChatMessage[],
  liveTail: readonly NativeChatMessage[]
): number {
  const overlap = base.findIndex((message) => message.id === liveTail[0]?.id)
  return Math.max(base.length, liveTail.length + Math.max(overlap, 0))
}

/** JSONL rows page by record byte start; OpenCode-family routes keep the full reread and its existing depth limits. */
export function nativeChatHistoryCursor(
  agent: AgentType,
  message: NativeChatMessage | undefined
): number | undefined {
  if (!message || resolveNativeChatTranscriptAgent(agent) === 'opencode') {
    return undefined
  }
  const cursor = message.transcriptOrder
  return Number.isSafeInteger(cursor) && cursor! >= 0 ? cursor : undefined
}

const assistantTextOf = (message: NativeChatMessage): string =>
  message.blocks
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
    .trim()

/** Why: a page ending on an assistant row and a held window starting on a completion row with the same text are one answer; keep the assistant row. */
export function prependOlderNativeChatHistoryPage(
  page: readonly NativeChatMessage[],
  held: readonly NativeChatMessage[]
): NativeChatMessage[] {
  const olderLast = page.at(-1)
  const heldFirst = held[0]
  if (
    olderLast &&
    heldFirst &&
    olderLast.id !== heldFirst.id &&
    olderLast.role === 'assistant' &&
    heldFirst.role === 'assistant' &&
    // Why: only a marked Copilot completion row may be dropped as an echo of an ordinary
    // assistant row; two distinct completion rows both stand, as in a full reverse read.
    heldFirst.taskCompleteSummary === true &&
    olderLast.taskCompleteSummary !== true
  ) {
    const text = assistantTextOf(olderLast)
    if (text && text === assistantTextOf(heldFirst)) {
      return [...page, ...held.slice(1)]
    }
  }
  return [...page, ...held]
}

/** A bounded live tail that starts after the held window's last row hides a gap only a full reread repairs. */
export function nativeChatLiveTailJoinsBase(
  agent: AgentType,
  base: readonly NativeChatMessage[],
  liveTail: readonly NativeChatMessage[]
): boolean {
  if (liveTail.length === 0) {
    return true
  }
  const start = nativeChatHistoryCursor(agent, liveTail[0])
  const end = nativeChatHistoryCursor(agent, base.at(-1))
  return start !== undefined && end !== undefined && start <= end
}
