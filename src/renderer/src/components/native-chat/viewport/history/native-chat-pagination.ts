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

/** The newest file a row's read covers; only rows that share it have comparable `transcriptOrder`. */
export function nativeChatTranscriptTip(message: NativeChatMessage | undefined) {
  return message?.transcriptSource?.split('.')[0]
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
  return Number.isSafeInteger(cursor) && (cursor! >= 0 || message.transcriptSource !== undefined)
    ? cursor
    : undefined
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
  if (nativeChatTranscriptTip(base.at(-1)) !== nativeChatTranscriptTip(liveTail[0])) {
    return false
  }
  const start = nativeChatHistoryCursor(agent, liveTail[0])
  const end = nativeChatHistoryCursor(agent, base.at(-1))
  return start !== undefined && end !== undefined && start <= end
}
