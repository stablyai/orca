// Mail or prompts queued in a finished run chat hold it open: a close would leave them unsent.
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { journalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'

/** Null while a card waits in the chat's queue (behind a usage limit, say). Else a check for the
 *  close's own lane that nothing was queued since. */
export async function runChatQueueAtRest(
  host: Pick<StructuredAgentSessionHost, 'conversation' | 'hasSession' | 'deps'>,
  sessionId: string
): Promise<(() => boolean) | null> {
  if (!host.hasSession(sessionId)) {
    const { journalDatabase, store } = host.deps
    const record = store.recordStamp(sessionId)
    const epoch = await journalDatabase.ensureSessionEpoch(sessionId)
    if (!epoch || !record) {
      return null
    }
    const reads = journalSqlReads(journalDatabase.readers, sessionId)
    const queue = await reads.queue({ kind: 'has-unsettled', facts: { reopenFloor: null } })
    if (queue.kind !== 'has-unsettled' || queue.held || (await reads.pendingSubmissions()).length) {
      return null
    }
    return () => !host.hasSession(sessionId) && store.recordStamp(sessionId) === record
  }
  const { journal } = await host.conversation(sessionId)
  const queue = journal.queuedMessages
  // Taken before the read: a card queued while it runs changes it.
  const revision = queue.revision()
  if (await queue.hasUnsettled()) {
    return null
  }
  return () => !journal.isClosed && queue.revision() === revision
}
