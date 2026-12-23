import type { OrchestrationDbConnection } from '../orchestration-db'
import type { MessageRow } from '../orchestration-records'
import { MESSAGE_COLUMN_LIST } from '../row-column-lists'
import { exposeMessageTimestamps } from '../utc-timestamp'

export type InboxReplyArgs = { mailbox?: string; runId?: string; limit?: number }

export type InboxReplyMessage = Omit<MessageRow, 'answer_sender_snapshot' | 'reply_to'>

/** Newest mail first, read or not, without marking it read. */
export function readInboxReply(
  connection: OrchestrationDbConnection,
  { mailbox, runId, limit = mailbox === undefined ? 20 : 100 }: InboxReplyArgs
): InboxReplyMessage[] {
  // Why: an `(? IS NULL OR run_id = ?)` predicate hides the sequence indexes and scans the table.
  const filters: string[] = []
  const filterArgs: string[] = []
  if (runId !== undefined) {
    filters.push('run_id = ?')
    filterArgs.push(runId)
  }
  if (mailbox !== undefined) {
    filters.push('to_handle = ?')
    filterArgs.push(mailbox)
  }
  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : ''
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MESSAGE_COLUMN_LIST names every column of MessageRow.
  const rows = connection.db
    .prepare(`SELECT ${MESSAGE_COLUMN_LIST} FROM messages ${where} ORDER BY sequence DESC LIMIT ?`)
    .all(...filterArgs, limit) as MessageRow[]
  return rows.map((row) => {
    const {
      answer_sender_snapshot: _answer,
      reply_to: _replyTo,
      ...message
    } = exposeMessageTimestamps(row)
    return message
  })
}
