import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { buildLocaleLowercaseIndex } from '../../../shared/locale-lowercase-index'
import { projectStructuredItemToNativeChat } from '../../../shared/agent-session/view/structured-agent-session-projection'
import {
  nativeChatFindSource,
  nativeChatFindText
} from '../../../shared/native-chat/find/native-chat-find-text'
import { hydrateJournalTextTail } from './journal-text-tail'
import type { JournalSqlScope } from './journal-sql-scope'
import {
  JOURNAL_FIND_ROWS_PAGE,
  JOURNAL_FIND_TEXTS_PAGE,
  type JournalFindRowsRead,
  type JournalFindRowsResult,
  type JournalFindTextsRead,
  type JournalFindTextsResult
} from './journal-find-reads'

// Running and live rows are left to the transcript's own Find, which sees them as they grow.
const SEARCHABLE = `hidden=0 AND kind='message' AND root=1 AND subagent_row=0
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
       FROM journal_items INDEXED BY journal_items_visible_position
       WHERE session_id=? AND epoch=? AND (sequence, sequence_index, ordinal) > (?, ?, ?)
         AND ${SEARCHABLE}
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

/** Each row's drawn prose text, parsed here on the reader rather than on main. */
export function readJournalFindTexts(
  { db, prefix, epoch }: JournalSqlScope,
  { itemIds }: JournalFindTextsRead
): JournalFindTextsResult {
  const payload = db.prepare(
    `SELECT payload_json, revision FROM journal_items WHERE session_id=? AND epoch=? AND item_id=? AND ${SEARCHABLE}`
  )
  const texts: JournalFindTextsResult['texts'] = []
  for (const itemId of itemIds.slice(0, JOURNAL_FIND_TEXTS_PAGE)) {
    const row = payload.get(...prefix, itemId)
    if (!row) {
      continue
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: payload_json holds the stored render item.
    const item = JSON.parse(String(row.payload_json)) as AgentJournalRenderItem
    const message = projectStructuredItemToNativeChat(hydrateJournalTextTail(db, prefix, item))
    const source = message && nativeChatFindSource(message)
    // Folded once here, so main counts with plain index scans and no per-match allocation.
    texts.push({
      itemId,
      revision: Number(row.revision),
      text: source ? buildLocaleLowercaseIndex(nativeChatFindText(source), false).text : ''
    })
  }
  return { kind: 'find-texts', epoch, texts }
}
