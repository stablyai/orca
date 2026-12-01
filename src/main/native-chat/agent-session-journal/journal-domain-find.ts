import type Database from '../../sqlite/sync-database'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import { projectStructuredItemToNativeChat } from '../../../shared/agent-session/view/structured-agent-session-projection'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import {
  clearNativeChatFindIncrementalDoc,
  countNativeChatFindIncremental
} from '../../../shared/native-chat/find/native-chat-find-incremental'
import {
  countNativeChatFindText,
  foldNativeChatFindQuery,
  nativeChatFindSourceText
} from '../../../shared/native-chat/find/native-chat-find-text'
import {
  JOURNAL_FIND_PAGE_SIZE,
  type JournalFindCursorRequest,
  type JournalFindCursorResult,
  type JournalFindDocument,
  type JournalFindPage,
  type JournalFindPageRequest,
  type JournalFindPosition
} from './journal-find-contract'
import {
  currentJournalTailFoldedChars,
  hasJournalSearchablePositionIndex,
  readJournalFindTextDelta
} from './database/journal-find-delta-schema'
import { readJournalSqlProjection } from './journal-sql-read-transaction'
import { readItemsByKindPage } from './journal-items-by-kind-page'
import { journalContextEpoch } from './context-epochs/journal-context-epoch'
import { readJournalFindChanges } from './journal-event-changes'
import type { JournalSqlScope } from './journal-sql-scope'

const PAGE_SIZE = JOURNAL_FIND_PAGE_SIZE
const SEARCHABLE_VISIBLE = `item.kind='message' AND item.root=1 AND item.subagent_row=0 AND item.message_role IN ('user', 'assistant')`
const SEARCHABLE = `item.hidden=0 AND ${SEARCHABLE_VISIBLE}`

type CachedFindDoc = { revision: number; foldedChars: number | null }
const findDocCaches = new WeakMap<Database.Database, BoundedMap<string, CachedFindDoc>>()

function findDocCacheFor(db: Database.Database): BoundedMap<string, CachedFindDoc> {
  let cache = findDocCaches.get(db)
  if (!cache) {
    cache = new BoundedMap<string, CachedFindDoc>({
      maxEntries: 256,
      maxBytes: 128 * 1024,
      sizeOf: (_entry, key) => 96 + 2 * key.length
    })
    findDocCaches.set(db, cache)
  }
  return cache
}

/** Reads only the Find cursor (and optional start-entry sequence) without scanning queue cards. */
export function readJournalFindCursorInScope(
  { db, epoch, prefix }: JournalSqlScope,
  request: JournalFindCursorRequest
): JournalFindCursorResult {
  const head = db
    .prepare(
      `SELECT last_sequence, context_boundary FROM journal_chat_state WHERE session_id=? AND epoch=?`
    )
    .get(...prefix)!
  const cursor = {
    epoch: journalContextEpoch(epoch, Number(head.context_boundary)),
    sequence: Number(head.last_sequence)
  }
  if (!request.entryId) {
    return { kind: 'find-cursor', cursor }
  }
  const entry = db
    .prepare(`SELECT sequence FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?`)
    .get(...prefix, request.entryId)
  return {
    kind: 'find-cursor',
    cursor,
    ...(entry ? { entrySequence: Number(entry.sequence) } : {})
  }
}

export function readJournalFindPage(
  db: Database.Database,
  sessionId: string,
  request: JournalFindPageRequest
): JournalFindPage {
  return readJournalSqlProjection(db, sessionId, (scope) =>
    readJournalFindPageInScope(scope, request)
  )
}

export function readJournalFindPageInScope(
  scope: JournalSqlScope,
  request: JournalFindPageRequest
): JournalFindPage {
  const { db, epoch, prefix } = scope
  const head = db
    .prepare(
      `SELECT last_sequence, context_boundary, retained_sequence FROM journal_chat_state WHERE session_id=? AND epoch=?`
    )
    .get(...prefix)!
  const headSequence = Number(head.last_sequence)
  if (
    journalContextEpoch(epoch, Number(head.context_boundary)) !== request.revision.epoch ||
    headSequence < request.revision.sequence
  ) {
    return { kind: 'find-page', documents: [], nextOrdinal: null, floor: 0, changed: true }
  }
  const clear = db
    .prepare(
      `SELECT sequence FROM journal_items INDEXED BY journal_items_context_clear WHERE session_id=? AND epoch=? AND hidden=0 AND context_clear=1 ORDER BY sequence DESC LIMIT 1`
    )
    .get(...prefix)
  const floor = Number(clear?.sequence ?? 0)
  if (request.changes) {
    return readJournalFindChanges(
      scope,
      request,
      request.changes,
      floor,
      Number(head.retained_sequence),
      headSequence
    )
  }
  if (request.changedIds) {
    return readJournalFindChangedIds(scope, request, floor, headSequence)
  }
  const idx = hasJournalSearchablePositionIndex(db)
    ? 'journal_items_searchable_position'
    : 'journal_items_visible_position'
  const afterPos =
    request.afterPosition && request.afterPosition.sequence >= floor
      ? request.afterPosition
      : undefined
  const ceiling = request.revision.sequence
  const whereAfter = afterPos
    ? 'AND (sequence, sequence_index, ordinal) > (?, ?, ?)'
    : 'AND sequence>=?'
  const params = afterPos
    ? [
        ...prefix,
        afterPos.sequence,
        afterPos.sequenceIndex,
        afterPos.ordinal,
        ceiling,
        PAGE_SIZE + 1
      ]
    : [...prefix, floor, ceiling, PAGE_SIZE + 1]
  const headers = db
    .prepare(
      `SELECT item_id, ordinal, sequence, sequence_index FROM journal_items item INDEXED BY ${idx}
       WHERE session_id=? AND epoch=? AND hidden=0 ${whereAfter} AND sequence<=? AND ${SEARCHABLE_VISIBLE}
       ORDER BY sequence, sequence_index, ordinal LIMIT ?`
    )
    .all(...params)
  const chosen = headers.slice(0, PAGE_SIZE)
  const nextHeader = headers.length > PAGE_SIZE ? chosen.at(-1) : undefined
  const next = nextHeader ? Number(nextHeader.ordinal) : null
  const page = findPage(scope, request.query, chosen, next, floor, true)
  const nextPosition: JournalFindPosition | null =
    page.nextOrdinal !== null && nextHeader
      ? {
          sequence: Number(nextHeader.sequence),
          sequenceIndex: Number(nextHeader.sequence_index),
          ordinal: Number(nextHeader.ordinal)
        }
      : null
  return { ...page, nextPosition, sequence: headSequence }
}

function hydrateSourceForItem(
  db: Database.Database,
  prefix: readonly [string, string],
  itemId: string
): string {
  const header = db
    .prepare(
      'SELECT item_id, ordinal FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?'
    )
    .get(...prefix, itemId)
  const item = header ? readItemsByKindPage(db, prefix, [header], null).items[0] : undefined
  const message = item ? projectStructuredItemToNativeChat(item) : null
  return message ? (message.drawnMarkdown ?? nativeChatFindSourceText(message) ?? '') : ''
}

function readJournalFindChangedIds(
  scope: JournalSqlScope,
  request: JournalFindPageRequest,
  floor: number,
  headSequence: number
): JournalFindPage {
  const { db, prefix } = scope
  const headers = db
    .prepare(
      `SELECT item_id, ordinal, revision, sequence, sequence_index FROM json_each(?) ids CROSS JOIN journal_items item
       WHERE session_id=? AND epoch=? AND item_id=ids.value AND ${SEARCHABLE} AND ordinal>? AND sequence>=? ORDER BY ordinal LIMIT ?`
    )
    .all(JSON.stringify(request.changedIds), ...prefix, request.afterOrdinal, floor, PAGE_SIZE + 1)
  const chosen = headers.slice(0, PAGE_SIZE)
  const next = headers.length > PAGE_SIZE ? Number(chosen.at(-1)!.ordinal) : null
  const folded = foldNativeChatFindQuery(request.query)
  const docCache = findDocCacheFor(db)
  const documents: JournalFindDocument[] = []
  const needsFull: SqliteRow[] = []
  for (const header of chosen) {
    const itemId = String(header.item_id)
    const rev = Number(header.revision)
    const docKey = `${prefix[0]}\0${prefix[1]}\0${itemId}`
    const cached = docCache.get(docKey)
    if (cached && rev >= cached.revision) {
      const delta =
        rev === cached.revision
          ? ''
          : readJournalFindTextDelta(db, prefix, itemId, cached.revision, rev, cached.foldedChars)
      if (delta !== null) {
        const count = countNativeChatFindIncremental({
          docKey,
          foldedQuery: folded,
          delta,
          readFullText: () => hydrateSourceForItem(db, prefix, itemId)
        })
        cached.revision = rev
        documents.push({
          entryId: itemId,
          count,
          sequence: Number(header.sequence),
          sequenceIndex: Number(header.sequence_index)
        })
        continue
      }
    }
    needsFull.push(header)
  }
  if (needsFull.length > 0) {
    documents.push(...findPage(scope, request.query, needsFull, next, floor, false).documents)
  }
  return { kind: 'find-page', nextOrdinal: next, documents, floor, sequence: headSequence }
}

function findPage(
  { db, prefix }: JournalSqlScope,
  query: string,
  headers: SqliteRow[],
  next: number | null,
  floor: number,
  onlyMatches: boolean
): JournalFindPage {
  const page = readItemsByKindPage(db, prefix, headers, next)
  const folded = foldNativeChatFindQuery(query)
  const docCache = findDocCacheFor(db)
  const documents: JournalFindDocument[] = []
  for (const item of page.items) {
    const docKey = `${prefix[0]}\0${prefix[1]}\0${item.itemId}`
    const message = projectStructuredItemToNativeChat(item)
    const text = message ? nativeChatFindSourceText(message) : null
    if (text === null || !message) {
      clearNativeChatFindIncrementalDoc(docKey)
      docCache.delete(docKey)
      continue
    }
    const source = message.drawnMarkdown ?? text
    const count = onlyMatches
      ? countNativeChatFindText(message, folded)!
      : countNativeChatFindIncremental({ docKey, foldedQuery: folded, readFullText: () => source })
    if (!onlyMatches) {
      docCache.set(docKey, {
        revision: item.revision,
        foldedChars: currentJournalTailFoldedChars(db, prefix, item.itemId)
      })
    }
    if (!onlyMatches || count > 0) {
      documents.push({
        entryId: item.itemId,
        count,
        sequence: item.sequence,
        sequenceIndex: item.sequenceIndex ?? 0
      })
    }
  }
  return { kind: 'find-page', nextOrdinal: page.nextOrdinal, documents, floor }
}
