import type Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { JOURNAL_DOMAIN_ITEM_COLUMNS } from './journal-domain-item-read-columns'
import type { ItemsByKindRowRead } from './journal-items-by-kind-page'
import {
  hasJournalStoredOutput,
  lazyJournalItemOutput,
  journalItemOutputPreview,
  journalStoredOutputWrites,
  journalStoredTextJsonBytes,
  storeJournalItemOutput
} from './journal-stored-output'
import { hydrateJournalTextTail } from './journal-text-tail'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../agent-session-wire/publication/history/agent-session-item-presentation-contract'
import { hydrateJournalItemOwner, hydratedItemOwnerWireBytes } from './journal-item-owner-column'

type Prefix = readonly [sessionId: string, epoch: string]

const WIRE_VERSION = JOURNAL_DOMAIN_ITEM_COLUMNS.indexOf('wire_version')
const WIRE_BYTES = JOURNAL_DOMAIN_ITEM_COLUMNS.indexOf('wire_bytes')

/** The one parse of a journal_items item column. */
export function readJournalStoredItem<T extends AgentJournalRenderItem = AgentJournalRenderItem>(
  db: Database.Database,
  prefix: Prefix,
  json: unknown,
  /** The row's `output_blob` when the read already selected it, saving a lookup per row. */
  blob?: unknown,
  /** The row's optional additive `item_owner_json` column, hydrated onto the in-memory item. */
  itemOwnerJson?: unknown
): T {
  const item: T = JSON.parse(String(json))
  return hydrateJournalStoredItem(db, prefix, item, blob, itemOwnerJson)
}

/** A row that selected `payload_json` and, to save a lookup, `output_blob` and `item_owner_json`. */
export function readJournalStoredRow(
  db: Database.Database,
  prefix: Prefix,
  row: { payload_json?: unknown; output_blob?: unknown; item_owner_json?: unknown }
): AgentJournalRenderItem {
  // A row that did not select the blob reads it by key, never as missing.
  return readJournalStoredItem(db, prefix, row.payload_json, row.output_blob, row.item_owner_json)
}

/** A page row's size counts its stored text, which is read only if the row joins the page. */
export function measureJournalStoredRow(
  db: Database.Database,
  prefix: Prefix,
  row: { payload_json?: unknown; output_blob?: unknown; item_owner_json?: unknown }
): ItemsByKindRowRead {
  const json = String(row.payload_json)
  const blob = row.output_blob
  const ownerJson = row.item_owner_json
  if (!(blob instanceof Uint8Array)) {
    const ownerExtra =
      typeof ownerJson === 'string' && ownerJson.length > 0
        ? Buffer.byteLength(ownerJson, 'utf8') + 13
        : 0
    return {
      bytes: json.length + ownerExtra,
      item: () =>
        hydrateJournalItemOwner(hydrateJournalTextTail(db, prefix, JSON.parse(json)), ownerJson)
    }
  }
  const parsed: AgentJournalRenderItem = JSON.parse(json)
  return {
    bytes:
      json.length +
      journalStoredTextJsonBytes(parsed) +
      hydratedItemOwnerWireBytes(parsed, ownerJson),
    item: () => hydrateJournalStoredItem(db, prefix, parsed, blob, ownerJson)
  }
}

/** Returns the same object when the item stores nothing, so callers can reuse its row text. */
export function hydrateJournalStoredItem<T extends AgentJournalRenderItem>(
  db: Database.Database,
  prefix: Prefix,
  item: T,
  blob?: unknown,
  itemOwnerJson?: unknown
): T {
  const owned = hydrateJournalItemOwner(item, itemOwnerJson)
  if (!hasJournalStoredOutput(owned)) {
    return hydrateJournalTextTail(db, prefix, owned)
  }
  // Read on first use of the output; a revision check keeps a later rewrite's blob out.
  return lazyJournalItemOutput(owned, () => {
    let held = blob
    if (held === undefined) {
      try {
        held = db
          .prepare(`SELECT output_blob FROM journal_items
            WHERE session_id=? AND epoch=? AND item_id=? AND revision=?`)
          .get(...prefix, owned.itemId, owned.revision)?.output_blob
      } catch {
        held = null
      }
    }
    return held instanceof Uint8Array ? held : null
  })
}

export type JournalStoredItemRow<V> = {
  payload: string
  values: V[]
  blob: Buffer | null
  /** The row's own blob holds this item's text (an item whose stored output could not be read). */
  keep: boolean
}

/** Row values for one item write: stored text moves to the blob; client-form columns stay as computed. */
export function journalStoredItemRow<V>(
  db: Database.Database,
  prefix: Prefix,
  item: AgentJournalRenderItem,
  payload: string,
  values: readonly V[],
  writes = journalStoredOutputWrites()
): JournalStoredItemRow<V | number> {
  if (hasJournalStoredOutput(item)) {
    const held = db
      .prepare(`SELECT 1 FROM journal_items
        WHERE session_id=? AND epoch=? AND item_id=? AND octet_length(output_blob) IS NOT NULL`)
      .get(...prefix, item.itemId)
    if (held) {
      return { payload, values: [...values], blob: null, keep: true }
    }
    // A fork or copy of an output that could not be read keeps its preview rather than failing.
    console.warn(`[agent-session-journal] kept only the preview of a saved output in ${prefix[0]}`)
    return {
      payload: JSON.stringify(journalItemOutputPreview(item)),
      values: [...values],
      blob: null,
      keep: false
    }
  }
  const stored = writes ? storeJournalItemOutput(item) : null
  if (!stored) {
    return { payload, values: [...values], blob: null, keep: false }
  }
  const next: (V | number)[] = [...values]
  // A null client size means "the stored payload's length", which the stored form no longer is.
  if (next[WIRE_VERSION] === AGENT_SESSION_ITEM_WIRE_VERSION) {
    next[WIRE_BYTES] ??= Buffer.byteLength(payload, 'utf8')
  }
  return { payload: JSON.stringify(stored.item), values: next, blob: stored.blob, keep: false }
}
