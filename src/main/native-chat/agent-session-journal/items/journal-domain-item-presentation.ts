import {
  dshTodoInput,
  isDshTaskItem
} from '#shared/agent-session/journal/agent-session-journal-task-list'
import { BoundedMap } from '#shared/collections/bounded-map'
import { JOURNAL_READER_REPLY_BYTE_LIMIT } from '../sql-reader/journal-sql-reader-reply-limit'
import { boundedStoredJson, boundedStoredJsonSql } from '../output/journal-stored-json-bounds'
import type Database from '../../../sqlite/sync-database'
import type { SqliteRow } from '../../../sqlite/sqlite-statement'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  boundedFrameItem,
  compactRecoveredDshPlan
} from '../../agent-session-wire/publication/history/agent-session-bounded-frame-item'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../../agent-session-wire/publication/history/agent-session-item-presentation-contract'
import {
  AGENT_SESSION_WIRE_PAYLOAD_HEAD_BYTES,
  agentJournalItemForWire,
  rememberAgentJournalItemWireForm
} from '../../agent-session-wire/publication/history/agent-session-item-wire-form'
import {
  HISTORY_PAGE_CONTENT_BUDGET_BYTES,
  type HistoryItemForm
} from '../../agent-session-wire/publication/history/agent-session-history-page-bounds'
import {
  decompressJournalWireBlob,
  JOURNAL_COMPRESSED_WIRE_VERSION,
  journalDomainItemDetail
} from './journal-domain-item-wire'
import { JOURNAL_ITEM_DETAIL_MAX_BYTES } from './journal-item-detail-limit'
import { hydrateJournalStoredItem, readJournalStoredItem } from './journal-stored-output-rows'
import { hydrateJournalItemOwner, hydratedItemOwnerWireBytes } from './journal-item-owner-column'
import {
  journalDomainDisplayTurnState,
  readJournalDomainStopStates,
  resolveJournalDomainDisplay,
  type JournalDomainItemTarget
} from './journal-domain-item-display'

// Version 1 could cut DSH task JSON in the middle of an input. Only oversized tool rows are suspect.
export function possibleShortenedDshSql(alias: string): string {
  // Stored output was detached after fitting its head. One byte can cost six in JSON.
  const lower = HISTORY_PAGE_CONTENT_BUDGET_BYTES - AGENT_SESSION_WIRE_PAYLOAD_HEAD_BYTES * 6
  return `(${alias}.wire_bytes IS NOT NULL AND ${alias}.kind='tool-call' AND ${alias}.item_id GLOB 'legacy:dsh:*'
    AND octet_length(${alias}.payload_json) BETWEEN
      CASE WHEN ${alias}.output_blob IS NOT NULL THEN ${lower} ELSE ${HISTORY_PAGE_CONTENT_BUDGET_BYTES + 1} END
      AND ${JOURNAL_READER_REPLY_BYTE_LIMIT})`
}

type PresentationTarget = JournalDomainItemTarget & { bounded?: boolean }

// Opening large details must not evict an entire page of compact phone plans.
const boundedDshHeads = new WeakMap<Database.Database, BoundedMap<string, Buffer | null>>()
const repairedDshHeads = new WeakMap<Database.Database, BoundedMap<string, Buffer | null>>()

function legacyDshPresentation(
  db: Database.Database,
  target: PresentationTarget,
  row: SqliteRow,
  item: AgentJournalRenderItem,
  detail = false
): AgentJournalRenderItem | null {
  const { body } = item
  if (
    row.possible_dsh !== 1 ||
    !item.shortened ||
    body.kind !== 'tool-call' ||
    body.taskInputShortened ||
    !isDshTaskItem(item.itemId, body.name)
  ) {
    return null
  }
  const key = JSON.stringify([
    target.sessionId,
    target.epoch,
    item.itemId,
    item.sequence,
    item.revision,
    detail ? 'detail' : target.bounded ? 'bounded' : 'client'
  ])
  const heads = target.bounded ? boundedDshHeads : repairedDshHeads
  const cache =
    heads.get(db) ??
    new BoundedMap<string, Buffer | null>({
      maxEntries: 1024,
      maxBytes: target.bounded
        ? HISTORY_PAGE_CONTENT_BUDGET_BYTES
        : 2 * JOURNAL_ITEM_DETAIL_MAX_BYTES - HISTORY_PAGE_CONTENT_BUDGET_BYTES,
      sizeOf: (json, id) => id.length * 2 + (json?.length ?? 0) + 128
    })
  const cached = cache.get(key)
  if (cached !== undefined) {
    if (cached === null) {
      return null
    }
    const restored: AgentJournalRenderItem = JSON.parse(cached.toString())
    if (!detail) {
      rememberAgentJournalItemWireForm(restored, cached.length)
    }
    return restored
  }
  // Older string cuts ended in an ellipsis. Check the source before treating one as a cut.
  const input = dshTodoInput(body.input)
  if (
    Array.isArray(input?.todos) &&
    !input.todos.some((task: { content: string }) => task.content.endsWith('…'))
  ) {
    cache.set(key, null)
    heads.set(db, cache)
    return null
  }
  const source = readWireSource(db, target, row)
  let fixed: AgentJournalRenderItem | null = null
  const plan = source.body.kind === 'tool-call' && dshTodoInput(source.body.input)
  if (source.body.kind === 'tool-call' && (input || plan)) {
    if (detail) {
      fixed = journalDomainItemDetail(source)
    } else {
      const form = agentJournalItemForWire(
        target.bounded && plan && source.body.state !== 'running'
          ? compactRecoveredDshPlan(source, plan)
          : source
      )
      fixed = target.bounded ? boundedFrameItem(form).item : form.item
    }
  }
  const json = fixed && Buffer.from(JSON.stringify(fixed))
  cache.set(key, json)
  heads.set(db, cache)
  return fixed
}

export function journalDomainClientFormColumns(alias = 'item'): string {
  const current = `${alias}.wire_version=${AGENT_SESSION_ITEM_WIRE_VERSION}`
  const compressed = `${alias}.wire_version=${JOURNAL_COMPRESSED_WIRE_VERSION}`
  const hasCompressed = `(${compressed} AND ${alias}.wire_blob IS NOT NULL)`
  return `${alias}.item_id,${alias}.wire_version,${possibleShortenedDshSql(alias)} AS possible_dsh,${boundedStoredJsonSql(
    `CASE WHEN ${current} THEN COALESCE(${alias}.wire_json,${alias}.payload_json)
      WHEN ${hasCompressed} THEN NULL
      ELSE ${alias}.payload_json END`,
    'client_json',
    {
      bytes: `CASE WHEN ${current} THEN COALESCE(octet_length(${alias}.wire_json),octet_length(${alias}.payload_json))
        WHEN ${hasCompressed} THEN 0
        ELSE octet_length(${alias}.payload_json) END`,
      shortenColumn: `${alias}.payload_json`
    }
  )},
    CASE WHEN ${current} THEN COALESCE(${alias}.wire_bytes,octet_length(${alias}.payload_json))
      WHEN ${compressed} THEN ${alias}.wire_bytes END AS client_bytes,
    CASE WHEN (${current} AND ${alias}.wire_json IS NOT NULL) OR ${hasCompressed} THEN NULL
      ELSE ${alias}.output_blob END AS output_blob,
    CASE WHEN ${compressed} THEN ${alias}.wire_blob END AS wire_blob,
    ${alias}.item_owner_json`
}

/** Decode only this selected set; callers retain admitted forms and discard a rejected whole group. */
export function readJournalDomainClientForms(
  db: Database.Database,
  target: PresentationTarget,
  ids: readonly string[],
  forms = new Map<string, HistoryItemForm>(),
  states?: ReadonlyMap<string, unknown>
): Map<string, HistoryItemForm> {
  const wanted = [...new Set(ids)].filter((id) => !forms.has(id))
  if (wanted.length === 0) {
    return forms
  }
  const wantedJson = JSON.stringify(wanted)
  // Unary + on the bound values keeps SQLite from recompiling this join on every live update.
  for (const row of db
    .prepare(`SELECT ${journalDomainClientFormColumns()} FROM json_each(?) wanted
    CROSS JOIN journal_items item
    WHERE item.session_id=+? AND item.epoch=+? AND item.item_id=wanted.value AND item.hidden=0`)
    .iterate(wantedJson, target.sessionId, target.epoch)) {
    if (
      row.wire_version !== AGENT_SESSION_ITEM_WIRE_VERSION &&
      row.wire_version !== JOURNAL_COMPRESSED_WIRE_VERSION &&
      states === undefined
    ) {
      states = readJournalDomainStopStates(db, target, wanted, wantedJson)
    }
    forms.set(String(row.item_id), readJournalDomainClientForm(db, target, row, states))
  }
  return forms
}

export function readJournalDomainClientForm(
  db: Database.Database,
  target: PresentationTarget,
  row: SqliteRow,
  states?: ReadonlyMap<string, unknown>
): HistoryItemForm {
  if (row.wire_version === JOURNAL_COMPRESSED_WIRE_VERSION) {
    if (
      row.wire_blob instanceof Uint8Array &&
      row.client_bytes !== null &&
      row.client_bytes !== undefined
    ) {
      const wireJson = decompressJournalWireBlob(row.wire_blob, Number(row.client_bytes))
      if (wireJson !== null) {
        const parsed: AgentJournalRenderItem = JSON.parse(wireJson)
        const item = hydrateJournalItemOwner(parsed, row.item_owner_json)
        return cachedClientForm(db, target, row, item)
      }
    }
    return agentJournalItemForWire(readWireSource(db, target, row))
  }
  const clientJson = boundedStoredJson(row, 'client_json')
  // The blob is selected only when the client form is the stored payload, never beside a saved head.
  const item = readJournalStoredItem(
    db,
    [target.sessionId, target.epoch],
    clientJson,
    row.output_blob,
    row.item_owner_json
  )
  return row.wire_version === AGENT_SESSION_ITEM_WIRE_VERSION
    ? cachedClientForm(db, target, row, item)
    : agentJournalItemForWire(
        resolveJournalDomainDisplay(
          item,
          row.wire_version,
          null,
          states && journalDomainDisplayTurnState(item, states)
        )
      )
}

function cachedClientForm(
  db: Database.Database,
  target: PresentationTarget,
  row: SqliteRow,
  item: AgentJournalRenderItem
): HistoryItemForm {
  const repaired = legacyDshPresentation(db, target, row, item)
  return repaired
    ? agentJournalItemForWire(repaired)
    : rememberAgentJournalItemWireForm(
        item,
        Number(row.client_bytes) + hydratedItemOwnerWireBytes(item, row.item_owner_json)
      )
}

// Use the canonical, bounded source for missing, damaged or obsolete wire heads.
function readWireSource(
  db: Database.Database,
  target: JournalDomainItemTarget,
  row: SqliteRow
): AgentJournalRenderItem {
  const fallback =
    row.wire_version === JOURNAL_COMPRESSED_WIRE_VERSION && row.client_json != null
      ? { payload_json: boundedStoredJson(row, 'client_json'), output_blob: row.output_blob }
      : db
          .prepare(
            `SELECT ${boundedStoredJsonSql('payload_json', 'payload_json', { shortenColumn: 'payload_json' })},
                output_blob FROM journal_items
              WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0`
          )
          .get(target.sessionId, target.epoch, String(row.item_id))
  return readJournalStoredItem(
    db,
    [target.sessionId, target.epoch],
    fallback ? boundedStoredJson(fallback, 'payload_json') : '{}',
    fallback?.output_blob,
    row.item_owner_json
  )
}

export function readJournalDomainClientItems(
  db: Database.Database,
  target: PresentationTarget,
  ids: readonly string[],
  forms?: Map<string, HistoryItemForm>,
  states?: ReadonlyMap<string, unknown>
): AgentJournalRenderItem[] {
  const selected = readJournalDomainClientForms(db, target, ids, forms, states)
  return ids.flatMap((id) => (selected.has(id) ? [selected.get(id)!.item] : []))
}

// Current rows keep a detail form within the detail limit; older rows hold only the whole item.
const DETAIL_JSON = `CASE WHEN wire_version=${AGENT_SESSION_ITEM_WIRE_VERSION}
  THEN COALESCE(detail_json,payload_json) ELSE payload_json END`
const DETAIL_BYTES = `CASE WHEN wire_version=${AGENT_SESSION_ITEM_WIRE_VERSION}
  THEN COALESCE(octet_length(detail_json),octet_length(payload_json)) ELSE octet_length(payload_json) END`

export function readJournalDomainItemDetail(
  db: Database.Database,
  target: JournalDomainItemTarget,
  itemId: string
): AgentJournalRenderItem | null {
  const row = db
    .prepare(`SELECT item_id,wire_version,item_owner_json,${possibleShortenedDshSql('journal_items')} AS possible_dsh,${boundedStoredJsonSql(DETAIL_JSON, 'detail_json', { bytes: DETAIL_BYTES, shortenColumn: 'payload_json' })} FROM journal_items
    WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0`)
    .get(target.sessionId, target.epoch, itemId)
  if (!row) {
    return null
  }
  const parsed: AgentJournalRenderItem = JSON.parse(String(boundedStoredJson(row, 'detail_json')))
  const item = hydrateJournalStoredItem(
    db,
    [target.sessionId, target.epoch],
    parsed,
    undefined,
    row.item_owner_json
  )
  if (
    row.wire_version === AGENT_SESSION_ITEM_WIRE_VERSION ||
    row.wire_version === JOURNAL_COMPRESSED_WIRE_VERSION
  ) {
    return legacyDshPresentation(db, target, row, item, true) ?? item
  }
  const states = readJournalDomainStopStates(db, target, [itemId])
  const displayed = resolveJournalDomainDisplay(
    item,
    row.wire_version,
    null,
    journalDomainDisplayTurnState(item, states)
  )
  return journalDomainItemDetail(
    item,
    item === parsed ? String(row.detail_json) : undefined,
    displayed
  )
}
