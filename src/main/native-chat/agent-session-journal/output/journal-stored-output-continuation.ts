import type Database from '../../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalContinuedPayload } from '../journal-reads'
import type { SqliteRow } from '../../../sqlite/sqlite-statement'
import { hydrateJournalStoredItem } from '../items/journal-stored-output-rows'
import {
  hydrateJournalItemOutputBounded,
  journalStoredOutputMarker,
  journalStoredRowRestoredBytes
} from './journal-stored-output'
import { hydrateJournalItemOwner } from '../items/journal-item-owner-column'
import {
  cutStoredContinuedField,
  takeContinuedField,
  CONTINUED_ROW_BYTES,
  CONTINUED_TEXT_BYTES
} from '../journal-sql-continuation-payload'

// Max JSON string literal size for any text <= CONTINUED_TEXT_BYTES (up to 6 bytes per UTF-8 byte + quotes).
const MAX_INLINE_STORED_JSON_BYTES = CONTINUED_TEXT_BYTES * 6 + 2
// Upper bound on inline preview + marker overhead so SQL only skips blobs guaranteed to be continued.
const STORED_PREVIEW_OVERHEAD_MARGIN = 8 * 1024

/** Skips fetching compressed blobs in SQLite when row metadata already proves the item is continued. */
export const EXPORT_STORED_BLOB = `CASE WHEN octet_length(output_blob) IS NULL THEN NULL
  ${(['output', 'patch'] as const)
    .map(
      (field) => `WHEN (json_extract(payload_json,'$.body.${field}.stored.truncated')=0
        AND json_extract(payload_json,'$.body.${field}.byteLength')>${CONTINUED_TEXT_BYTES}
        AND octet_length(payload_json)+COALESCE(json_extract(payload_json,'$.body.${field}.stored.jsonBytes'),json_extract(payload_json,'$.body.${field}.byteLength'))>${CONTINUED_ROW_BYTES + STORED_PREVIEW_OVERHEAD_MARGIN})
        OR json_extract(payload_json,'$.body.${field}.stored.jsonBytes')>${MAX_INLINE_STORED_JSON_BYTES}
        THEN NULL`
    )
    .join(' ')}
  ELSE output_blob END`

export type ResolvedContinuationItem = {
  item: AgentJournalRenderItem
  taken: Pick<JournalContinuedPayload, 'field' | 'bytes'> | null
}

export function resolveInlineContinuationItem(
  db: Database.Database,
  prefix: readonly [sessionId: string, epoch: string],
  parsed: AgentJournalRenderItem,
  row: SqliteRow
): ResolvedContinuationItem {
  const item = hydrateJournalStoredItem(db, prefix, parsed, row.output_blob, row.item_owner_json)
  return { item, taken: takeContinuedField(item) }
}

function storedOutputBounds(item: AgentJournalRenderItem) {
  const info = journalStoredOutputMarker(item)
  if (!info) {
    return null
  }
  const { field, payload, marker } = info
  const jsonBytes = marker.jsonBytes ?? null
  if (!marker.truncated) {
    return {
      field,
      payload,
      truncated: false,
      minTextBytes: payload.byteLength,
      maxTextBytes: payload.byteLength
    }
  }
  const maxUnescaped = jsonBytes !== null ? Math.max(0, jsonBytes - 2) : payload.byteLength
  return {
    field,
    payload,
    truncated: true,
    // Each UTF-8 byte expands to at most 6 bytes as a JSON string escape.
    minTextBytes: jsonBytes !== null ? Math.ceil(maxUnescaped / 6) : 0,
    maxTextBytes: Math.min(payload.byteLength, maxUnescaped)
  }
}

function storedOutputExcerptItem<T extends AgentJournalRenderItem>(item: T): T {
  const info = journalStoredOutputMarker(item)
  if (!info) {
    return item
  }
  const { head, byteLength, digest } = info.payload
  const payload = { head, byteLength, digest, truncated: info.marker.truncated }
  const body =
    item.body.kind === 'tool-call'
      ? { ...item.body, output: payload }
      : item.body.kind === 'diff'
        ? { ...item.body, patch: payload }
        : item.body
  return { ...item, body }
}

/** Resolves a stored-output row without inflating large blobs that only need an excerpt. */
export function resolveStoredContinuationItem(
  db: Database.Database,
  prefix: readonly [sessionId: string, epoch: string],
  json: string,
  parsed: AgentJournalRenderItem,
  row: SqliteRow
): ResolvedContinuationItem {
  const bounds = storedOutputBounds(parsed)
  if (!bounds) {
    return resolveInlineContinuationItem(db, prefix, parsed, row)
  }
  const restoredBytes = journalStoredRowRestoredBytes(json, parsed)
  const minRowBytes =
    restoredBytes ??
    Buffer.byteLength(json, 'utf8') -
      Buffer.byteLength(JSON.stringify(bounds.payload), 'utf8') +
      Buffer.byteLength(
        JSON.stringify({
          head: '',
          byteLength: bounds.payload.byteLength,
          digest: bounds.payload.digest,
          truncated: bounds.truncated
        }),
        'utf8'
      ) +
      bounds.minTextBytes

  // Metadata already proves the row and text exceed inline limits: use the stored preview without decoding.
  if (minRowBytes > CONTINUED_ROW_BYTES && bounds.minTextBytes > CONTINUED_TEXT_BYTES) {
    const item = hydrateJournalItemOwner(storedOutputExcerptItem(parsed), row.item_owner_json)
    return { item, taken: { field: bounds.field, bytes: bounds.maxTextBytes } }
  }

  // Metadata proves the stored text fits inline without cutting.
  if (
    (restoredBytes !== null && restoredBytes <= CONTINUED_ROW_BYTES) ||
    bounds.maxTextBytes <= CONTINUED_TEXT_BYTES
  ) {
    const item = hydrateJournalStoredItem(
      db,
      prefix,
      parsed,
      row.output_blob ?? undefined,
      row.item_owner_json
    )
    return { item, taken: null }
  }

  // Legacy marker without jsonBytes or truncated text in the 32–192 KiB escape band: bound decompression.
  const owned = hydrateJournalItemOwner(parsed, row.item_owner_json)
  const blob =
    row.output_blob instanceof Uint8Array
      ? row.output_blob
      : loadStoredOutputBlob(db, prefix, owned)
  const hydrated = hydrateJournalItemOutputBounded(owned, blob, MAX_INLINE_STORED_JSON_BYTES)
  if (hydrated.status === 'exceeds-bound') {
    const item = storedOutputExcerptItem(owned)
    return { item, taken: { field: bounds.field, bytes: bounds.maxTextBytes } }
  }
  const item = hydrated.item
  const taken = hydrated.status === 'hydrated' ? cutStoredContinuedField(item, restoredBytes) : null
  return { item, taken }
}

function loadStoredOutputBlob(
  db: Database.Database,
  prefix: readonly [sessionId: string, epoch: string],
  item: AgentJournalRenderItem
): Uint8Array | null {
  try {
    const held = db
      .prepare(`SELECT output_blob FROM journal_items
        WHERE session_id=? AND epoch=? AND item_id=? AND revision=?`)
      .get(...prefix, item.itemId, item.revision)?.output_blob
    return held instanceof Uint8Array ? held : null
  } catch {
    return null
  }
}
