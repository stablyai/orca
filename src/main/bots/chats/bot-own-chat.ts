// A bot's own chat, as its chat list counts one; never a worker a Dispatch started in its home.
import type { AgentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import { isStructuredWorkerSession } from '../../runtime/orchestration/addressing/orchestration-party'
import type { AgentSessionRecordReader } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { SessionPartyReader } from '../../runtime/orchestration/addressing/session-party-reader'
import { botChatRecordRow } from '../../runtime/rpc/methods/bots/chats/chat-list'

/** A session whose party can't be read is not proven a chat. */
function mayBeStructuredWorker(
  sessionId: OrcaSessionId,
  db: SessionPartyReader,
  store: AgentSessionRecordReader
): boolean {
  try {
    return isStructuredWorkerSession(sessionId, db, store)
  } catch {
    return true
  }
}

export function isBotOwnChat(
  record: AgentSessionConversationView,
  db: SessionPartyReader,
  store: AgentSessionRecordReader
): boolean {
  // Whether the list shows a record does not depend on which root it is listed under.
  return (
    isOrcaSessionId(record.sessionId) &&
    botChatRecordRow(record, (id) => id, new Map()) !== null &&
    !mayBeStructuredWorker(record.sessionId, db, store)
  )
}
