import type { OrchestrationDb } from '../orchestration-db'
import type { MessageRow, MessageType } from '../orchestration-records'
import { exposeMessageListTimestamps } from '../utc-timestamp'

export function getAllMessages(this: OrchestrationDb, toHandle: string, limit = 20): MessageRow[] {
  return exposeMessageListTimestamps(
    this.db
      .prepare('SELECT * FROM messages WHERE to_handle = ? ORDER BY sequence DESC LIMIT ?')
      .all(toHandle, limit) as MessageRow[]
  )
}

export function getInbox(this: OrchestrationDb, limit = 20, runId?: string): MessageRow[] {
  return exposeMessageListTimestamps(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over messages returns the row shape its schema and MessageRow define, like every row cast in db/.
    (runId === undefined
      ? this.db.prepare('SELECT * FROM messages ORDER BY sequence DESC LIMIT ?').all(limit)
      : // Why: an `(? IS NULL OR run_id = ?)` predicate hides idx_messages_run_sequence and scans the table.
        this.db
          .prepare('SELECT * FROM messages WHERE run_id = ? ORDER BY sequence DESC LIMIT ?')
          .all(runId, limit)) as MessageRow[]
  )
}

// History reads include all messages without marking them read.
export function getAllMessagesForHandle(
  this: OrchestrationDb,
  toHandle: string,
  limit = 100,
  types?: MessageType[],
  runId?: string
): MessageRow[] {
  const typed = types && types.length > 0
  const typeFilter = typed ? `AND type IN (${types.map(() => '?').join(',')})` : ''
  const typeArgs = typed ? types : []
  // Why: splitting runId lets SQLite walk idx_messages_(run_)to_handle_sequence in order without a temp B-tree sort.
  const hasRunId = runId != null
  const sql = hasRunId
    ? `SELECT * FROM messages WHERE run_id = ? AND to_handle = ? ${typeFilter} ORDER BY sequence DESC LIMIT ?`
    : `SELECT * FROM messages WHERE to_handle = ? ${typeFilter} ORDER BY sequence DESC LIMIT ?`
  const args = hasRunId ? [runId, toHandle, ...typeArgs, limit] : [toHandle, ...typeArgs, limit]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over messages returns the row shape its schema and MessageRow define, like every row cast in db/.
  return exposeMessageListTimestamps(this.db.prepare(sql).all(...args) as MessageRow[])
}

// Resume after the outbound ask and return only replies addressed to this worker.
export function getThreadMessagesFor(
  this: OrchestrationDb,
  threadId: string,
  toHandle: string,
  afterSequence?: number
): MessageRow[] {
  if (afterSequence !== undefined) {
    return exposeMessageListTimestamps(
      this.db
        .prepare(
          'SELECT * FROM messages WHERE thread_id = ? AND to_handle = ? AND sequence > ? ORDER BY sequence ASC'
        )
        .all(threadId, toHandle, afterSequence) as MessageRow[]
    )
  }
  return exposeMessageListTimestamps(
    this.db
      .prepare('SELECT * FROM messages WHERE thread_id = ? AND to_handle = ? ORDER BY sequence ASC')
      .all(threadId, toHandle) as MessageRow[]
  )
}
