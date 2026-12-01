import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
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
  { db, prefix }: JournalSqlScope,
  { after }: JournalFindRowsRead
): JournalFindRowsResult {
  const clear = db
    .prepare(
      `SELECT sequence FROM journal_items INDEXED BY journal_items_context_clear
       WHERE session_id=? AND epoch=? AND hidden=0 AND context_clear=1 ORDER BY sequence DESC LIMIT 1`
    )
    .get(...prefix)
  const rows = db
    .prepare(
      `SELECT item_id, sequence, sequence_index, ordinal, revision
       FROM journal_items INDEXED BY journal_items_visible_position
       WHERE session_id=? AND epoch=? AND sequence>=? AND (sequence, sequence_index, ordinal) > (?, ?, ?)
         AND ${SEARCHABLE}
       ORDER BY sequence, sequence_index, ordinal LIMIT ?`
    )
    .all(
      ...prefix,
      Number(clear?.sequence ?? 0),
      after?.sequence ?? -1,
      after?.sequenceIndex ?? -1,
      after?.ordinal ?? -1,
      JOURNAL_FIND_ROWS_PAGE + 1
    )
    .map((row) => ({
      itemId: String(row.item_id),
      sequence: Number(row.sequence),
      sequenceIndex: Number(row.sequence_index),
      ordinal: Number(row.ordinal),
      revision: Number(row.revision)
    }))
  return {
    kind: 'find-rows',
    rows: rows.slice(0, JOURNAL_FIND_ROWS_PAGE),
    done: rows.length <= JOURNAL_FIND_ROWS_PAGE
  }
}

/** Each row's drawn prose text, parsed here on the reader rather than on main. */
export function readJournalFindTexts(
  { db, prefix }: JournalSqlScope,
  { itemIds }: JournalFindTextsRead
): JournalFindTextsResult {
  const payload = db.prepare(
    `SELECT payload_json FROM journal_items WHERE session_id=? AND epoch=? AND item_id=? AND ${SEARCHABLE}`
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
    texts.push({ itemId, revision: item.revision, text: source ? nativeChatFindText(source) : '' })
  }
  return { kind: 'find-texts', texts }
}
