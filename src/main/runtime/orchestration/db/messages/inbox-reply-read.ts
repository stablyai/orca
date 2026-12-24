import type { OrchestrationDbConnection } from '../orchestration-db'
import type { MessageRow } from '../orchestration-records'
import { MESSAGE_COLUMN_LIST } from '../row-column-lists'
import { exposeMessageTimestamps } from '../utc-timestamp'

// One page is copied onto the runtime's thread at once and must fit the reader's capped heap.
const PAGE_MAX_ROWS = 500
const PAGE_MAX_CHARS = 1024 * 1024

const WORKTREE_PARTIES = `WITH dispatches AS (
  SELECT dispatch_id, agent_terminal_handle FROM worker_dispatches WHERE worktree_id = ?
), parties(address) AS (
  SELECT 'dispatch:' || dispatch_id FROM dispatches
  UNION SELECT agent_terminal_handle FROM dispatches WHERE agent_terminal_handle IS NOT NULL
  UNION SELECT terminal_handle FROM worker_terminal_resources WHERE worktree_id = ?
  UNION SELECT value FROM json_each(?)
)`

export type InboxReplyArgs = {
  mailbox?: string
  worktree?: { id: string; terminalHandles: readonly string[] }
  runId?: string
  /** SQLite's LIMIT: a negative one is no limit. */
  limit: number
  /** Only mail older than this sequence. */
  beforeSequence?: number
}

export type InboxReplyMessage = Omit<MessageRow, 'answer_sender_snapshot' | 'reply_to'>

export type InboxReplyPage = { messages: InboxReplyMessage[]; more: boolean }

/** Newest mail first, read or not, without marking it read. A page is never empty while mail remains. */
export function readInboxReply(
  connection: OrchestrationDbConnection,
  { mailbox, runId, worktree, limit, beforeSequence }: InboxReplyArgs
): InboxReplyPage {
  // Why: an `(? IS NULL OR run_id = ?)` predicate hides the sequence indexes and scans the table.
  const filters: string[] = []
  const filterArgs: (string | number)[] = []
  if (worktree) {
    filters.push(
      '(from_handle IN (SELECT address FROM parties) OR to_handle IN (SELECT address FROM parties))'
    )
    filterArgs.push(worktree.id, worktree.id, JSON.stringify(worktree.terminalHandles))
  }
  if (runId !== undefined) {
    filters.push('run_id = ?')
    filterArgs.push(runId)
  }
  if (mailbox !== undefined) {
    filters.push('to_handle = ?')
    filterArgs.push(mailbox)
  }
  if (beforeSequence !== undefined) {
    filters.push('sequence < ?')
    filterArgs.push(beforeSequence)
  }
  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : ''
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MESSAGE_COLUMN_LIST names every column of MessageRow.
  const rows = connection.db
    .prepare(
      `${worktree ? WORKTREE_PARTIES : ''} SELECT ${MESSAGE_COLUMN_LIST} FROM messages ${where} ORDER BY sequence DESC LIMIT ?`
    )
    .iterate(...filterArgs, limit) as Iterable<MessageRow>
  const messages: InboxReplyMessage[] = []
  let chars = 0
  for (const row of rows) {
    const {
      answer_sender_snapshot: _answer,
      reply_to: _replyTo,
      ...message
    } = exposeMessageTimestamps(row)
    chars += textLength(message)
    if (messages.length === PAGE_MAX_ROWS || (messages.length > 0 && chars > PAGE_MAX_CHARS)) {
      return { messages, more: true }
    }
    messages.push(message)
  }
  return { messages, more: false }
}

function textLength(message: InboxReplyMessage): number {
  let length = 0
  for (const value of Object.values(message)) {
    length += typeof value === 'string' ? value.length : 0
  }
  return length
}
