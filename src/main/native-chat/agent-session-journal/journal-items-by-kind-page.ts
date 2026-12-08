import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type Database from '../../sqlite/sync-database'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalItemKindsSelection } from './journal-reads'
import { measureJournalStoredRow } from './journal-stored-output-rows'
import { boundedStoredJson, boundedStoredJsonSql } from './journal-stored-json-bounds'
import {
  JOURNAL_PREVIEW_ITEM_MAX_BYTES,
  projectJournalPreviewRow
} from './journal-preview-item-projection'
import { hasJournalTextTailTable } from './journal-text-tail'

/**
 * A row-count page of tool output can reach hundreds of MB, which main decodes on its shared heap;
 * rows past this much JSON go to the next page, staying below the 4 MiB truncated worker-send
 * threshold. A lone larger row still goes alone, so the visit always advances; one past the reply
 * limit goes shortened.
 */
export const ITEMS_BY_KIND_PAGE_JSON_BUDGET = 2 * 2 ** 20

/**
 * A preview page's items, as UTF-8 JSON, stay within the reply size less an envelope reserve
 * (1,507,328 B); only a page's first row may pass it, as for full pages. This bounds bytes only:
 * item count or depth can still mark a send's shape as large, and a two-byte serialization can
 * reach about twice this (~3 MiB, under the 4 MiB large-send threshold). Smaller pages mean more
 * per-kind header queries.
 */
const ITEMS_BY_KIND_PREVIEW_REPLY_BYTES = 1.5 * 2 ** 20
const ITEMS_BY_KIND_PREVIEW_ENVELOPE_RESERVE_BYTES = 64 * 1024
const ITEMS_BY_KIND_PREVIEW_ITEMS_BYTES =
  ITEMS_BY_KIND_PREVIEW_REPLY_BYTES - ITEMS_BY_KIND_PREVIEW_ENVELOPE_RESERVE_BYTES

/** A row's decoded JSON length, and its item, decoded only once the row fits the page. */
export type ItemsByKindRowRead = { bytes: number; item: () => AgentJournalRenderItem }

function readInlineRow(row: Record<string, unknown>): ItemsByKindRowRead {
  const json = String(row.payload_json)
  return { bytes: json.length, item: () => JSON.parse(json) }
}

/** `rows` are the chosen items in ordinal order, read lazily so rows past the budget stay unread. */
export function budgetItemsByKindPage(
  rows: Iterable<Record<string, unknown>>,
  nextOrdinal: number | null,
  budget = ITEMS_BY_KIND_PAGE_JSON_BUDGET,
  read: (row: Record<string, unknown>) => ItemsByKindRowRead = readInlineRow
): { items: AgentJournalRenderItem[]; nextOrdinal: number | null } {
  const items: AgentJournalRenderItem[] = []
  let used = 0
  let lastKept = -1
  for (const row of rows) {
    const { bytes, item } = read(row)
    if (items.length > 0 && used + bytes > budget) {
      return { items, nextOrdinal: lastKept }
    }
    used += bytes
    lastKept = Number(row.ordinal)
    items.push(item())
  }
  return { items, nextOrdinal }
}

const PAYLOAD_JSON = boundedStoredJsonSql('payload_json', 'payload_json', {
  shortenColumn: 'payload_json'
})

/** One kind's item headers after an ordinal, in order; `running` keeps only rows still saved as
 *  running, walking the unsettled-row index rather than every row of the kind. `byAgent` keeps
 *  one subagent's rows (bound before the kind), found through the producer index. */
export function itemsByKindHeadersSql(running: boolean, byAgent = false, liveWork = false): string {
  if (byAgent) {
    // Seeks journal_items_producer_ordinal where the journal's writer built it (not named: a
    // read-only open may lack it).
    return `SELECT item_id,ordinal FROM journal_items
      WHERE session_id=? AND epoch=? AND hidden=0 AND producer_agent_id IS NOT NULL
        AND producer_agent_id=? AND kind=? AND ordinal>?
        ${running ? "AND lifecycle_state='running'" : ''}
      ORDER BY ordinal LIMIT ?`
  }
  if (running || liveWork) {
    const predicate =
      running && liveWork
        ? "(lifecycle_state='running' OR live_work=1)"
        : liveWork
          ? 'live_work=1'
          : "lifecycle_state='running'"
    return `SELECT item_id,ordinal FROM journal_items INDEXED BY journal_items_unsettled
      WHERE session_id=? AND epoch=? AND hidden=0
        AND (lifecycle_state IN ('running','pending') OR live_work=1)
        AND ${predicate} AND kind=? AND ordinal>?
      ORDER BY ordinal LIMIT ?`
  }
  return `SELECT item_id,ordinal FROM journal_items INDEXED BY journal_items_kind
    WHERE session_id=? AND epoch=? AND hidden=0 AND kind=? AND ordinal>?
    ORDER BY ordinal LIMIT ?`
}

/** The headers query's bindings, in `itemsByKindHeadersSql`'s order. */
function itemsByKindHeaderArgs(
  prefix: readonly [sessionId: string, epoch: string],
  kind: string,
  page: { agentId?: string; afterOrdinal: number; limit: number }
): (string | number)[] {
  const agent = page.agentId !== undefined ? [page.agentId] : []
  return [...prefix, ...agent, kind, page.afterOrdinal, page.limit + 1]
}

/** Payload by primary key, so a page cut by the budget looks up no further rows. */
export const ITEMS_BY_KIND_PAYLOAD_SQL = `SELECT ${PAYLOAD_JSON},ordinal,output_blob,item_owner_json FROM journal_items
  WHERE session_id=? AND epoch=? AND item_id=?`

// A preview row past the item ceiling comes back with its tool output or patch head cut, so the
// reader parses less of it before projecting it.
const PREVIEW_PAYLOAD_JSON = boundedStoredJsonSql('payload_json', 'payload_json', {
  shortenColumn: 'payload_json',
  shortenAbove: JOURNAL_PREVIEW_ITEM_MAX_BYTES
})

// A text-tail append saves a row past its payload's revision; a whole read reports the newest
// tail row's seq, found here by a primary-key seek without reading any tail text.
const TAIL_REVISION = `(SELECT MAX(tail.seq) FROM journal_text_tail tail
  WHERE tail.session_id=journal_items.session_id AND tail.epoch=journal_items.epoch
    AND tail.item_id=journal_items.item_id)`

// A preview page never reads a blob or optional owner metadata: compressed outputs stay as their previews.
function itemsByKindPreviewSql(tails: boolean): string {
  return `SELECT ${PREVIEW_PAYLOAD_JSON},ordinal,${tails ? TAIL_REVISION : 'NULL'} AS tail_revision
    FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?`
}

/** Each chosen item's row, in order, read only as the page budget asks for it. */
export function* itemsByKindPayloads(
  chosen: readonly SqliteRow[],
  lookup: (itemId: SqliteRow[string]) => SqliteRow | undefined
): Generator<SqliteRow> {
  for (const header of chosen) {
    const row = lookup(header.item_id)
    if (row) {
      yield row
    }
  }
}

/** A preview row counted at its projected UTF-8 size plus its comma; its tail's text is not joined. */
function readPreviewRow(row: Record<string, unknown>): ItemsByKindRowRead {
  const { item, bytes } = projectJournalPreviewRow(
    String(boundedStoredJson(row, 'payload_json')),
    Number(row.tail_revision ?? 0)
  )
  return { bytes: bytes + 1, item: () => item }
}

/** One budgeted page of the chosen items, stored outputs restored and counted at full size, or as previews. */
function readItemsByKindPage(
  db: Database.Database,
  prefix: readonly [sessionId: string, epoch: string],
  chosen: readonly SqliteRow[],
  nextOrdinal: number | null,
  previews = false
): { items: AgentJournalRenderItem[]; nextOrdinal: number | null } {
  // The tail table is probed per page, as whole reads probe it per row.
  const payload = db.prepare(
    previews ? itemsByKindPreviewSql(hasJournalTextTailTable(db)) : ITEMS_BY_KIND_PAYLOAD_SQL
  )
  const rows = itemsByKindPayloads(chosen, (itemId) => payload.get(...prefix, itemId))
  if (previews) {
    // Each row counts a comma; with one byte held back, that covers the array's two brackets.
    return budgetItemsByKindPage(
      rows,
      nextOrdinal,
      ITEMS_BY_KIND_PREVIEW_ITEMS_BYTES - 1,
      readPreviewRow
    )
  }
  return budgetItemsByKindPage(rows, nextOrdinal, undefined, (row) =>
    measureJournalStoredRow(db, prefix, {
      payload_json: String(boundedStoredJson(row, 'payload_json')),
      output_blob: row.output_blob,
      item_owner_json: row.item_owner_json
    })
  )
}

/** One page of rows of these kinds after an ordinal (all, running ones, or one agent's), in order. */
export function readItemsByKind(
  db: Database.Database,
  prefix: readonly [sessionId: string, epoch: string],
  page: JournalItemKindsSelection & {
    running?: boolean
    liveWork?: boolean
    agentId?: string
    afterOrdinal: number
    limit: number
  }
): { items: AgentJournalRenderItem[]; nextOrdinal: number | null } {
  const sql = itemsByKindHeadersSql(
    page.running === true,
    page.agentId !== undefined,
    page.liveWork === true
  )
  const kinds: readonly AgentJournalItemBody['kind'][] = page.kinds
  const headers = [...new Set(kinds)]
    .flatMap((kind) => db.prepare(sql).all(...itemsByKindHeaderArgs(prefix, kind, page)))
    .sort((a, b) => Number(a.ordinal) - Number(b.ordinal))
  const chosen = headers.slice(0, page.limit)
  const next = headers.length > page.limit ? Number(chosen.at(-1)!.ordinal) : null
  return readItemsByKindPage(db, prefix, chosen, next, page.outputs === 'preview')
}
