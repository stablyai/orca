import { boundedStoredJson, boundedStoredJsonSql } from '../output/journal-stored-json-bounds'
import type Database from '../../../sqlite/sync-database'
import type { SqliteRow } from '../../../sqlite/sqlite-statement'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../../agent-session-wire/publication/history/agent-session-item-presentation-contract'
import {
  agentJournalItemForWire,
  rememberAgentJournalItemWireForm
} from '../../agent-session-wire/publication/history/agent-session-item-wire-form'
import type { HistoryItemForm } from '../../agent-session-wire/publication/history/agent-session-history-page-bounds'
import {
  decompressJournalWireBlob,
  JOURNAL_COMPRESSED_WIRE_VERSION,
  journalDomainItemDetail
} from './journal-domain-item-wire'
import { hydrateJournalStoredItem, readJournalStoredItem } from './journal-stored-output-rows'
import { hydrateJournalItemOwner, hydratedItemOwnerWireBytes } from './journal-item-owner-column'
import {
  journalDomainDisplayTurnState,
  readJournalDomainStopStates,
  resolveJournalDomainDisplay,
  type JournalDomainItemTarget
} from './journal-domain-item-display'

export function journalDomainClientFormColumns(alias = 'item'): string {
  const current = `${alias}.wire_version=${AGENT_SESSION_ITEM_WIRE_VERSION}`
  const compressed = `${alias}.wire_version=${JOURNAL_COMPRESSED_WIRE_VERSION}`
  const hasCompressed = `(${compressed} AND ${alias}.wire_blob IS NOT NULL)`
  return `${alias}.item_id,${alias}.wire_version,${boundedStoredJsonSql(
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
  target: JournalDomainItemTarget,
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
  target: JournalDomainItemTarget,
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
        return rememberAgentJournalItemWireForm(
          item,
          Number(row.client_bytes) + hydratedItemOwnerWireBytes(item, row.item_owner_json)
        )
      }
    }
    // Fallback when wire_blob is missing/damaged: read canonical payload + output_blob by key.
    const fallback =
      row.client_json != null
        ? { payload_json: boundedStoredJson(row, 'client_json'), output_blob: row.output_blob }
        : db
            .prepare(
              `SELECT ${boundedStoredJsonSql('payload_json', 'payload_json', { shortenColumn: 'payload_json' })},
                output_blob FROM journal_items
              WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0`
            )
            .get(target.sessionId, target.epoch, String(row.item_id))
    const full = readJournalStoredItem(
      db,
      [target.sessionId, target.epoch],
      fallback ? boundedStoredJson(fallback, 'payload_json') : '{}',
      fallback?.output_blob,
      row.item_owner_json
    )
    return agentJournalItemForWire(full)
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
    ? rememberAgentJournalItemWireForm(
        item,
        Number(row.client_bytes) + hydratedItemOwnerWireBytes(item, row.item_owner_json)
      )
    : agentJournalItemForWire(
        resolveJournalDomainDisplay(
          item,
          row.wire_version,
          null,
          states && journalDomainDisplayTurnState(item, states)
        )
      )
}

export function readJournalDomainClientItems(
  db: Database.Database,
  target: JournalDomainItemTarget,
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
    .prepare(`SELECT wire_version,item_owner_json,${boundedStoredJsonSql(DETAIL_JSON, 'detail_json', { bytes: DETAIL_BYTES, shortenColumn: 'payload_json' })} FROM journal_items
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
    return item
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
