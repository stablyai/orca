import type Database from '../../sqlite/sync-database'
import { AgentSessionRefusalError } from '../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  PENDING_AUDIO_SQL,
  QUEUED_BODIES_SQL,
  queuedSendBytesRefusal
} from './queued-messages/queued-message-published-bytes'

/** A personal edit replaces one visible card and must leave room for late audio returns. */
export function checkQueuedEditCapacity(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  messageId: string,
  body: AgentJournalMessageItem
): void {
  const { sessionId, epoch } = target
  const pending = db.prepare(PENDING_AUDIO_SQL).all(sessionId, epoch)
  if (!pending.length) {
    return
  }
  const others = db.prepare(QUEUED_BODIES_SQL).all(sessionId, epoch, JSON.stringify([messageId]))
  const refusal = queuedSendBytesRefusal([...others, ...pending], body, true)
  if (refusal) {
    throw new AgentSessionRefusalError(refusal)
  }
}
