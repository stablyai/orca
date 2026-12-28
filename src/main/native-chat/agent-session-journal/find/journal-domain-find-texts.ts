import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { findFoldedText, type FindFoldMode } from '../../../../shared/locale-lowercase-index'
import { projectStructuredItemToNativeChat } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import {
  nativeChatFindSource,
  nativeChatFindText
} from '../../../../shared/native-chat/find/native-chat-find-text'
import { scanNativeChatFindMatches } from '../../../../shared/native-chat/find/native-chat-find-match-count'
import { hasJournalTextTailTable, hydrateJournalTextTail } from '../text-tail/journal-text-tail'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { JOURNAL_READER_REPLY_BYTE_LIMIT } from '../sql-reader/journal-sql-reader-reply-limit'
import {
  JOURNAL_FIND_TEXTS_PAGE,
  type JournalFindTextsRead,
  type JournalFindTextsResult
} from './journal-find-reads'
import { JOURNAL_FIND_SEARCHABLE } from './journal-domain-find'

const FIND_PAGE_SOURCE_BYTES = 8 * 2 ** 20
const FIND_PAGE_REPLY_BYTES = JOURNAL_READER_REPLY_BYTE_LIMIT / 4
// Markdown is parsed as a whole. Keep the rare count-only read bounded, too.
const FIND_SINGLE_SOURCE_BYTES = JOURNAL_READER_REPLY_BYTE_LIMIT
const FIND_SINGLE_REPLY_BYTES = (3 * JOURNAL_READER_REPLY_BYTE_LIMIT) / 4

/** Each row's drawn prose text, parsed here on the reader rather than on main. */
export function readJournalFindTexts(
  scope: JournalSqlScope,
  { itemIds, foldedQuery, foldSearchVariants }: JournalFindTextsRead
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
    // Isolate a large row so projections that still fit the text cache can be reused across queries.
    const large = bytes > FIND_PAGE_SOURCE_BYTES
    const replyLimit = texts.length === 0 ? FIND_SINGLE_REPLY_BYTES : FIND_PAGE_REPLY_BYTES
    if (texts.length > 0 && (large || replyBytes + entryBytes + 2 * bytes > replyLimit)) {
      break
    }
    if (replyBytes + entryBytes > replyLimit) {
      if (consumed === 0) {
        throw new Error('Journal Find row identity exceeds the page budget')
      }
      break
    }
    if (sourceBytes > 0 && sourceBytes + bytes > FIND_PAGE_SOURCE_BYTES) {
      break
    }
    const revision = Number(header.revision)
    const text =
      bytes <= FIND_SINGLE_SOURCE_BYTES
        ? foldFindText(scope, payload.get(...prefix, itemId)?.payload_json, foldSearchVariants)
        : null
    sourceBytes += bytes
    replyBytes += entryBytes
    if (text !== null && replyBytes + 2 * text.length <= replyLimit) {
      texts.push({ itemId, revision, text })
      replyBytes += 2 * text.length
    } else {
      // Keep the count from this parse even when the projected string cannot cross the wire.
      const count = text === null ? null : scanNativeChatFindMatches(text, foldedQuery).count
      texts.push({ itemId, revision, count })
    }
    consumed++
    if (large || replyBytes > FIND_PAGE_REPLY_BYTES) {
      break
    }
  }
  return { kind: 'find-texts', epoch, consumed, texts }
}

function findTextSizeStatement({ db }: JournalSqlScope) {
  const tailBytes = hasJournalTextTailTable(db)
    ? `+ COALESCE((SELECT SUM(octet_length(text)) FROM journal_text_tail AS tail
       WHERE tail.session_id=item.session_id AND tail.epoch=item.epoch
       AND tail.item_id=item.item_id), 0)`
    : ''
  return db.prepare(`SELECT revision, octet_length(payload_json) ${tailBytes} AS bytes
    FROM journal_items AS item WHERE session_id=? AND epoch=? AND item_id=? AND ${JOURNAL_FIND_SEARCHABLE}`)
}

function findTextPayloadStatement({ db }: JournalSqlScope) {
  return db.prepare(
    'SELECT payload_json FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?'
  )
}

function foldFindText(
  { db, prefix }: JournalSqlScope,
  payload: unknown,
  foldSearchVariants: FindFoldMode
): string {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the admitted payload holds the stored render item.
  const item = JSON.parse(String(payload)) as AgentJournalRenderItem
  const message = projectStructuredItemToNativeChat(hydrateJournalTextTail(db, prefix, item))
  const source = message && nativeChatFindSource(message)
  return source
    ? findFoldedText(
        nativeChatFindText(source, message.drawnMarkdown !== undefined),
        foldSearchVariants
      )
    : ''
}
