import type Database from '../../sqlite/sync-database'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import { projectStructuredItemToNativeChat } from '../../../shared/agent-session/view/structured-agent-session-projection'
import type { NativeChatFindDocument } from '../../../shared/native-chat/find/native-chat-session-find'
import {
  countNativeChatFindText,
  foldNativeChatFindQuery
} from '../../../shared/native-chat/find/native-chat-find-text'
import { readJournalSqlProjection } from './journal-sql-read-transaction'
import { readItemsByKindPage } from './journal-items-by-kind-page'
import { journalContextEpoch } from './context-epochs/journal-context-epoch'
import { readJournalEventChanges } from './journal-event-changes'
import type { JournalSqlScope } from './journal-sql-scope'

export const JOURNAL_FIND_PAGE_SIZE = 128
const PAGE_SIZE = JOURNAL_FIND_PAGE_SIZE
const CHANGE_EVENTS_PER_PAGE = 64
const SEARCHABLE_VISIBLE = `item.kind='message' AND item.root=1 AND item.subagent_row=0
  AND item.message_role IN ('user', 'assistant')`
const SEARCHABLE = `item.hidden=0 AND ${SEARCHABLE_VISIBLE}`
type Document = NativeChatFindDocument & { sequence: number; sequenceIndex: number }

export type JournalFindPosition = {
  sequence: number
  sequenceIndex: number
  ordinal: number
}

export type JournalFindPageRequest = {
  kind: 'find-page'
  query: string
  afterOrdinal: number
  /** Keyset cursor for cold scans over `journal_items_visible_position` starting at context floor. */
  afterPosition?: JournalFindPosition
  revision: AgentJournalCursor
  changes?: { after: number; floor: number }
  /** Paginate body search over a deduplicated set of changed item IDs without rescanning history. */
  changedIds?: readonly string[]
}

export type JournalFindPage = {
  kind: 'find-page'
  nextOrdinal: number | null
  nextPosition?: JournalFindPosition | null
  documents: Document[]
  changed?: true
  floor: number
  /** Latest observed journal sequence in this epoch; monotonic tail appends do not abort scans. */
  sequence?: number
  changedIds?: string[]
  nextChange?: number
  rescan?: true
}

export type JournalSqlFindReads = {
  findCursor(signal?: AbortSignal): Promise<AgentJournalCursor>
  findPage(
    input: Omit<JournalFindPageRequest, 'kind'>,
    signal?: AbortSignal
  ): Promise<JournalFindPage>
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
    .prepare(`SELECT last_sequence, context_boundary, retained_sequence
      FROM journal_chat_state WHERE session_id=? AND epoch=?`)
    .get(...prefix)!
  const headSequence = Number(head.last_sequence)
  const epochChanged =
    journalContextEpoch(epoch, Number(head.context_boundary)) !== request.revision.epoch
  // Monotonic tail appends are tolerated; callers freeze each delta pass ceiling and catch up in bounded passes.
  if (epochChanged || headSequence < request.revision.sequence) {
    return { kind: 'find-page', documents: [], nextOrdinal: null, floor: 0, changed: true }
  }
  const clear = db
    .prepare(`SELECT sequence FROM journal_items INDEXED BY journal_items_context_clear
    WHERE session_id=? AND epoch=? AND hidden=0 AND context_clear=1
    ORDER BY sequence DESC LIMIT 1`)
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
    const headers = db
      .prepare(`SELECT item_id, ordinal FROM json_each(?) ids CROSS JOIN journal_items item
        WHERE session_id=? AND epoch=? AND item_id=ids.value AND ${SEARCHABLE}
        AND ordinal>? AND sequence>=? ORDER BY ordinal LIMIT ?`)
      .all(
        JSON.stringify(request.changedIds),
        ...prefix,
        request.afterOrdinal,
        floor,
        PAGE_SIZE + 1
      )
    const chosen = headers.slice(0, PAGE_SIZE)
    const next = headers.length > PAGE_SIZE ? Number(chosen.at(-1)!.ordinal) : null
    return { ...findPage(scope, request.query, chosen, next, floor), sequence: headSequence }
  }
  const afterPosition =
    request.afterPosition && request.afterPosition.sequence >= floor
      ? request.afterPosition
      : undefined
  const ceiling = request.revision.sequence
  const headers = afterPosition
    ? db
        .prepare(`SELECT item_id, ordinal, sequence, sequence_index
          FROM journal_items item INDEXED BY journal_items_visible_position
          WHERE session_id=? AND epoch=? AND hidden=0
            AND (sequence, sequence_index, ordinal) > (?, ?, ?)
            AND sequence<=?
            AND ${SEARCHABLE_VISIBLE}
          ORDER BY sequence, sequence_index, ordinal LIMIT ?`)
        .all(
          ...prefix,
          afterPosition.sequence,
          afterPosition.sequenceIndex,
          afterPosition.ordinal,
          ceiling,
          PAGE_SIZE + 1
        )
    : db
        .prepare(`SELECT item_id, ordinal, sequence, sequence_index
          FROM journal_items item INDEXED BY journal_items_visible_position
          WHERE session_id=? AND epoch=? AND hidden=0
            AND sequence>=? AND sequence<=?
            AND ${SEARCHABLE_VISIBLE}
          ORDER BY sequence, sequence_index, ordinal LIMIT ?`)
        .all(...prefix, floor, ceiling, PAGE_SIZE + 1)
  const chosen = headers.slice(0, PAGE_SIZE)
  const next = headers.length > PAGE_SIZE ? Number(chosen.at(-1)!.ordinal) : null
  const page = findPage(scope, request.query, chosen, next, floor)
  const nextHeader =
    page.nextOrdinal !== null
      ? chosen.find((header) => Number(header.ordinal) === page.nextOrdinal)
      : undefined
  const nextPosition: JournalFindPosition | null = nextHeader
    ? {
        sequence: Number(nextHeader.sequence),
        sequenceIndex: Number(nextHeader.sequence_index),
        ordinal: Number(nextHeader.ordinal)
      }
    : null
  return { ...page, nextPosition, sequence: headSequence }
}

function findPage(
  { db, prefix }: JournalSqlScope,
  query: string,
  headers: SqliteRow[],
  next: number | null,
  floor: number
): JournalFindPage {
  const page = readItemsByKindPage(db, prefix, headers, next)
  const folded = foldNativeChatFindQuery(query)
  const documents: Document[] = []
  for (const item of page.items) {
    const message = projectStructuredItemToNativeChat(item)
    const count = message ? countNativeChatFindText(message, folded) : null
    if (count !== null) {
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

function readJournalFindChanges(
  scope: JournalSqlScope,
  request: JournalFindPageRequest,
  previous: NonNullable<JournalFindPageRequest['changes']>,
  floor: number,
  retained: number,
  headSequence: number
): JournalFindPage {
  const rescan: JournalFindPage = {
    kind: 'find-page',
    documents: [],
    nextOrdinal: null,
    floor,
    rescan: true
  }
  if (floor !== previous.floor || previous.after < retained) {
    return rescan
  }
  const { db, prefix } = scope
  const ceiling = request.revision.sequence
  const events = db
    .prepare(`SELECT sequence, changes_json FROM journal_events
      WHERE session_id=? AND epoch=? AND sequence>? AND sequence<=?
      ORDER BY sequence LIMIT ?`)
    .all(...prefix, previous.after, ceiling, CHANGE_EVENTS_PER_PAGE)
  const ids = new Set<string>()
  let through = previous.after
  for (const event of events) {
    if (Number(event.sequence) !== through + 1) {
      return rescan
    }
    const changes = readJournalEventChanges(String(event.changes_json))
    if (!changes) {
      return rescan
    }
    for (const item of changes.items) {
      ids.add(item.itemId)
    }
    for (const id of changes.removedItemIds ?? []) {
      ids.add(id)
    }
    through++
  }
  if (events.length < CHANGE_EVENTS_PER_PAGE && through !== ceiling) {
    return rescan
  }
  return {
    kind: 'find-page',
    documents: [],
    nextOrdinal: null,
    floor,
    sequence: headSequence,
    changedIds: [...ids],
    ...(through < ceiling ? { nextChange: through } : {})
  }
}
