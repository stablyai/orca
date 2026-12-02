import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { buildLocaleLowercaseIndex } from '../../../shared/locale-lowercase-index'
import { projectStructuredItemToNativeChat } from '../../../shared/agent-session/view/structured-agent-session-projection'
import {
  nativeChatFindSource,
  nativeChatFindText
} from '../../../shared/native-chat/find/native-chat-find-text'
import { scanNativeChatFindMatches } from '../../../shared/native-chat/find/native-chat-find-match-count'
import { hasJournalTextTailTable, hydrateJournalTextTail } from './journal-text-tail'
import type { JournalSqlScope } from './journal-sql-scope'
import { JOURNAL_READER_REPLY_BYTE_LIMIT } from './journal-sql-reader-reply-limit'
import {
  JOURNAL_FIND_ROWS_PAGE,
  JOURNAL_FIND_TEXTS_PAGE,
  type JournalFindRowsRead,
  type JournalFindRowsResult,
  type JournalFindTextCountRead,
  type JournalFindTextCountResult,
  type JournalFindTextsRead,
  type JournalFindTextsResult
} from './journal-find-reads'

// Running and live rows are left to the transcript's own Find, which sees them as they grow.
const SEARCHABLE = `hidden=0 AND kind='message' AND root=1 AND subagent_row=0
  AND message_role IN ('user','assistant')
  AND COALESCE(lifecycle_state,'') NOT IN ('running','pending') AND live_work=0`

const FIND_PAGE_SOURCE_BYTES = 8 * 2 ** 20
const FIND_PAGE_REPLY_BYTES = JOURNAL_READER_REPLY_BYTE_LIMIT / 4
// Markdown is parsed as a whole. Keep the rare count-only read bounded, too.
const FIND_SINGLE_SOURCE_BYTES = 32 * 2 ** 20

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
  scope: JournalSqlScope,
  { itemIds }: JournalFindTextsRead
): JournalFindTextsResult {
  const { prefix, epoch } = scope
  const size = findTextSizeStatement(scope)
  const payload = findTextPayloadStatement(scope)
  const texts: JournalFindTextsResult['texts'] = []
  let consumed = 0
  let sourceBytes = 0
  let replyBytes = 2 * epoch.length + 256
  for (const itemId of itemIds.slice(0, JOURNAL_FIND_TEXTS_PAGE)) {
    const header = size.get(...prefix, itemId)
    if (!header) {
      consumed++
      continue
    }
    const bytes = Number(header.bytes)
    const entryBytes = 2 * itemId.length + 128
    if (replyBytes + entryBytes > FIND_PAGE_REPLY_BYTES) {
      if (consumed === 0) {
        throw new Error('Journal Find row identity exceeds the page budget')
      }
      break
    }
    if (sourceBytes > 0 && sourceBytes + bytes > FIND_PAGE_SOURCE_BYTES) {
      break
    }
    let text: string | null = null
    if (bytes <= FIND_PAGE_SOURCE_BYTES) {
      sourceBytes += bytes
      text = foldFindText(scope, payload.get(...prefix, itemId)?.payload_json)
      if (replyBytes + entryBytes + 2 * text.length > FIND_PAGE_REPLY_BYTES) {
        if (consumed > 0) {
          break
        }
        text = null
      }
    }
    replyBytes += entryBytes + 2 * (text?.length ?? 0)
    texts.push({ itemId, revision: Number(header.revision), text })
    consumed++
  }
  return { kind: 'find-texts', epoch, consumed, texts }
}

/** Count large messages on the reader without transferring their text. */
export function readJournalFindTextCount(
  scope: JournalSqlScope,
  { row, epoch, foldedQuery }: JournalFindTextCountRead
): JournalFindTextCountResult {
  if (scope.epoch !== epoch) {
    return { kind: 'find-text-count', count: null }
  }
  const header = findTextSizeStatement(scope).get(...scope.prefix, row.itemId)
  if (
    !header ||
    Number(header.revision) !== row.revision ||
    Number(header.bytes) > FIND_SINGLE_SOURCE_BYTES
  ) {
    return { kind: 'find-text-count', count: null }
  }
  const payload = findTextPayloadStatement(scope).get(...scope.prefix, row.itemId)?.payload_json
  const text = foldFindText(scope, payload)
  return { kind: 'find-text-count', count: scanNativeChatFindMatches(text, foldedQuery).count }
}

function findTextSizeStatement({ db }: JournalSqlScope) {
  const tailBytes = hasJournalTextTailTable(db)
    ? `+ COALESCE((SELECT SUM(octet_length(text)) FROM journal_text_tail AS tail
       WHERE tail.session_id=item.session_id AND tail.epoch=item.epoch
       AND tail.item_id=item.item_id), 0)`
    : ''
  return db.prepare(`SELECT revision, octet_length(payload_json) ${tailBytes} AS bytes
    FROM journal_items AS item WHERE session_id=? AND epoch=? AND item_id=? AND ${SEARCHABLE}`)
}

function findTextPayloadStatement({ db }: JournalSqlScope) {
  return db.prepare(
    'SELECT payload_json FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?'
  )
}

function foldFindText({ db, prefix }: JournalSqlScope, payload: unknown): string {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the admitted payload holds the stored render item.
  const item = JSON.parse(String(payload)) as AgentJournalRenderItem
  const message = projectStructuredItemToNativeChat(hydrateJournalTextTail(db, prefix, item))
  const source = message && nativeChatFindSource(message)
  return source ? buildLocaleLowercaseIndex(nativeChatFindText(source), false).text : ''
}
