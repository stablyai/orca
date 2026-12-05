import type { AgentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import type { BotChatRow } from '../../shared/bots/bot-chat-row'
import type { BotHomeOf } from '../../shared/bots/bot-home-of'
import { clearedInto } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'

/** No turn and no provider session: older chats with history predate `lastTurn` but have a session. */
export function botChatRecordEmpty(record: AgentSessionConversationView): boolean {
  return (
    !record.lastTurn &&
    record.providerHandleChain.length === 0 &&
    !record.conversationName &&
    !record.forkedFrom
  )
}

/** A record's row as the bot's chat list shows it, listed by its lineage's root; null for a record
 *  that is not an Orca chat or was cleared into a successor. Whether it takes mail is the caller's. */
export function botChatRecordRow(
  record: AgentSessionConversationView,
  rootOf: (id: string) => string,
  /** Each Home's /clear root, by whose Home it is. */
  homeRoots: ReadonlyMap<string, BotHomeOf>
): Omit<BotChatRow, 'self' | 'closed'> | null {
  if (!isOrcaSessionId(record.sessionId) || clearedInto(record) !== null) {
    return null
  }
  const id = rootOf(record.sessionId)
  const turn = record.lastTurn
  const homeOf = homeRoots.get(id)
  return {
    id,
    title: record.conversationName ?? null,
    lastActivityAt: turn?.at ?? record.updatedAt,
    lastAsked: turn?.prompt ?? null,
    lastSaid: turn?.reply ?? null,
    home: homeOf !== undefined,
    ...(homeOf ? { homeOf } : {})
  }
}
