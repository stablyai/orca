import type { OrchestrationDbConnection } from '../orchestration-db'
import type { MessageRow } from '../orchestration-records'
import { MESSAGE_COLUMN_LIST } from '../row-column-lists'
import { exposeMessageTimestamps } from '../utc-timestamp'

const INBOX_REPLY_MAX_ROWS = 1_000
// JSON size: the runtime's thread copies and serializes the whole reply, about 2 ms per MiB.
const INBOX_REPLY_MAX_BYTES = 1024 * 1024

export type InboxReplyArgs = { mailbox?: string; runId?: string; limit?: number }

export type InboxReply = {
  messages: Omit<MessageRow, 'answer_sender_snapshot' | 'reply_to'>[]
  /** The reply's own cap, not the caller's `limit`, held messages back. */
  truncated: boolean
}

/** Newest mail first, read or not, without marking it read. */
export function readInboxReply(
  connection: OrchestrationDbConnection,
  { mailbox, runId, limit = mailbox === undefined ? 20 : 100 }: InboxReplyArgs
): InboxReply {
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
  const rows = connection.db
    .prepare(`SELECT ${MESSAGE_COLUMN_LIST} FROM messages ${where} ORDER BY sequence DESC LIMIT ?`)
    .iterate(...filterArgs, limit)
  const messages: InboxReply['messages'] = []
  let bytes = 0
  for (const row of rows) {
    const {
      answer_sender_snapshot: _answer,
      reply_to: _replyTo,
      ...message
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MESSAGE_COLUMN_LIST names every column of MessageRow.
    } = exposeMessageTimestamps(row as MessageRow)
    bytes += Buffer.byteLength(JSON.stringify(message))
    // The newest message always goes out whole, so an oversized one stays readable.
    if (
      messages.length === INBOX_REPLY_MAX_ROWS ||
      (messages.length > 0 && bytes > INBOX_REPLY_MAX_BYTES)
    ) {
      return { messages, truncated: true }
    }
    messages.push(message)
  }
  return { messages, truncated: false }
}
