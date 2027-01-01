import { AGENT_SESSION_HISTORY_MAX_LIMIT } from '#shared/agent-session/agent-session-wire'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import {
  JOURNAL_FIND_ROWS_PAGE,
  type JournalFindContextRead,
  type JournalFindContextResult,
  type JournalFindRowsRead,
  type JournalFindRowsResult
} from './journal-find-reads'

const FOLLOWING_MESSAGES = 20
// A history page also stops after this many rows of any agent.
const HISTORY_PAGE_ROWS = 2 * AGENT_SESSION_HISTORY_MAX_LIMIT

// Running and live rows are left to the transcript's own Find, which sees them as they grow.
export const JOURNAL_FIND_SEARCHABLE = `hidden=0 AND kind='message' AND root=1 AND subagent_row=0
  AND message_role IN ('user','assistant')
  AND COALESCE(lifecycle_state,'') NOT IN ('running','pending') AND live_work=0`

/** One keyset page of searchable rows since the latest /clear, where the transcript starts. */
export function readJournalFindRows(
  { db, prefix, epoch }: JournalSqlScope,
  { after }: JournalFindRowsRead
): JournalFindRowsResult {
  const head = db
    .prepare('SELECT last_sequence FROM journal_chat_state WHERE session_id=? AND epoch=?')
    .get(...prefix)
  const revision = { epoch, sequence: Number(head?.last_sequence ?? 0) }
  if (after === undefined) {
    return { kind: 'find-rows', revision, rows: [], done: true }
  }
  const clear = db
    .prepare(
      `SELECT sequence FROM journal_items INDEXED BY journal_items_context_clear
       WHERE session_id=? AND epoch=? AND hidden=0 AND context_clear=1 ORDER BY sequence DESC LIMIT 1`
    )
    .get(...prefix)
  const floor = Number(clear?.sequence ?? 0)
  const start =
    after && after.sequence >= floor ? [after.sequence, after.sequenceIndex, after.ordinal] : null
  const rows = db
    .prepare(
      `SELECT item_id, sequence, sequence_index, ordinal, revision
       FROM journal_items INDEXED BY journal_items_root_position
       WHERE session_id=? AND epoch=? AND (sequence, sequence_index, ordinal) > (?, ?, ?)
         AND ${JOURNAL_FIND_SEARCHABLE}
       ORDER BY sequence, sequence_index, ordinal LIMIT ?`
    )
    // One tuple bound, so each page seeks past the last instead of rescanning from the /clear.
    .all(...prefix, ...(start ?? [floor, -1, -1]), JOURNAL_FIND_ROWS_PAGE + 1)
    .map((row) => ({
      itemId: String(row.item_id),
      sequence: Number(row.sequence),
      sequenceIndex: Number(row.sequence_index),
      ordinal: Number(row.ordinal),
      revision: Number(row.revision)
    }))
  return {
    kind: 'find-rows',
    revision,
    rows: rows.slice(0, JOURNAL_FIND_ROWS_PAGE),
    done: rows.length <= JOURNAL_FIND_ROWS_PAGE
  }
}

export function readJournalFindContext(
  { db, prefix }: JournalSqlScope,
  { sequence }: JournalFindContextRead
): JournalFindContextResult {
  const head = db
    .prepare('SELECT last_sequence FROM journal_chat_state WHERE session_id=? AND epoch=?')
    .get(...prefix)
  const rows = db
    .prepare(
      `SELECT sequence, root=1 AND subagent_row=0 AS own, ${JOURNAL_FIND_SEARCHABLE} AS searchable
       FROM journal_items INDEXED BY journal_items_visible_position
       WHERE session_id=? AND epoch=? AND hidden=0 AND sequence>?
       ORDER BY sequence, sequence_index, ordinal LIMIT ?`
    )
    .all(...prefix, sequence, HISTORY_PAGE_ROWS)
  let last: number | undefined
  let own = 0
  let messages = 0
  let endsInMessage = false
  for (const [at, row] of rows.entries()) {
    own += Number(row.own)
    // The row itself takes the page's last place.
    if (own >= AGENT_SESSION_HISTORY_MAX_LIMIT || at + 1 >= HISTORY_PAGE_ROWS) {
      break
    }
    if (row.searchable === 1) {
      messages++
      endsInMessage = true
    }
    // A cursor can't split a sequence.
    if (row.sequence !== rows[at + 1]?.sequence) {
      if (endsInMessage) {
        last = Number(row.sequence)
      }
      if (messages >= FOLLOWING_MESSAGES) {
        break
      }
      endsInMessage = false
    }
  }
  if (last === undefined) {
    return { kind: 'find-context' }
  }
  // History refuses a cursor past the head, so a page holding the head's row is the tail.
  const contextBefore = last < Number(head?.last_sequence ?? 0) ? last + 1 : null
  return { kind: 'find-context', contextBefore }
}
