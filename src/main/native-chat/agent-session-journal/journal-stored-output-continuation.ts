import type Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalContinuedPayload } from './journal-reads'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import { hydrateJournalStoredItem } from './journal-stored-output-rows'
import {
  hydrateJournalItemOutputBounded,
  journalStoredOutputMarker,
  journalStoredRowRestoredBytes
} from './journal-stored-output'
import { hydrateJournalItemOwner, hydratedItemOwnerWireBytes } from './journal-item-owner-column'

// Rows under this size carry their whole text; a larger tool output or patch streams in byte chunks.
export const CONTINUED_ROW_BYTES = 64 * 1024
export const CONTINUED_TEXT_BYTES = 32 * 1024
// Byte slices pass NUL; a character cut at either edge only blurs the summary's excerpt.
export const EXCERPT_BYTES = 8 * 1024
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

export type ContinuationReplyBudget = { remainingBytes: number }

export type ResolvedContinuationItem = {
  item: AgentJournalRenderItem
  taken: Pick<JournalContinuedPayload, 'field' | 'bytes'> | null
}

function fitsReplyBudget(
  budget: ContinuationReplyBudget | undefined,
  bytes: number,
  hasPrior: boolean
): boolean {
  return !budget || !hasPrior || bytes <= budget.remainingBytes
}

function consumeReplyBudget(
  budget: ContinuationReplyBudget | undefined,
  bytes: number,
  hasPrior: boolean
): boolean {
  if (!fitsReplyBudget(budget, bytes, hasPrior)) {
    return false
  }
  if (budget) {
    budget.remainingBytes = Math.max(0, budget.remainingBytes - bytes)
  }
  return true
}

export function continuedPayload(item: AgentJournalRenderItem, field: 'output' | 'patch') {
  const { body } = item
  return field === 'patch'
    ? body.kind === 'diff'
      ? body.patch
      : undefined
    : body.kind === 'tool-call'
      ? body.output
      : undefined
}

export function resolveInlineContinuationItem(
  db: Database.Database,
  prefix: readonly [sessionId: string, epoch: string],
  json: string,
  parsed: AgentJournalRenderItem,
  row: SqliteRow,
  budget: ContinuationReplyBudget | undefined,
  hasPrior: boolean
): ResolvedContinuationItem | null {
  if (budget) {
    const bytes =
      Buffer.byteLength(json, 'utf8') + hydratedItemOwnerWireBytes(parsed, row.item_owner_json)
    if (!consumeReplyBudget(budget, bytes, hasPrior)) {
      return null
    }
  }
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

/**
 * Resolves a stored-output row without inflating large blobs that only need an excerpt, and checks
 * any reply budget before decompressing smaller blobs.
 */
export function resolveStoredContinuationItem(
  db: Database.Database,
  prefix: readonly [sessionId: string, epoch: string],
  json: string,
  parsed: AgentJournalRenderItem,
  row: SqliteRow,
  budget: ContinuationReplyBudget | undefined,
  hasPrior: boolean
): ResolvedContinuationItem | null {
  const bounds = storedOutputBounds(parsed)
  if (!bounds) {
    return resolveInlineContinuationItem(db, prefix, json, parsed, row, budget, hasPrior)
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
    if (
      budget &&
      !consumeReplyBudget(budget, Buffer.byteLength(JSON.stringify(item), 'utf8'), hasPrior)
    ) {
      return null
    }
    return { item, taken: { field: bounds.field, bytes: bounds.maxTextBytes } }
  }

  // Metadata proves the stored text fits inline without cutting: check budget before hydrating.
  if (
    (restoredBytes !== null && restoredBytes <= CONTINUED_ROW_BYTES) ||
    bounds.maxTextBytes <= CONTINUED_TEXT_BYTES
  ) {
    if (budget) {
      const ownerExtra = hydratedItemOwnerWireBytes(parsed, row.item_owner_json)
      const estimatedBytes =
        (restoredBytes ?? Buffer.byteLength(json, 'utf8') + bounds.maxTextBytes) + ownerExtra
      if (!consumeReplyBudget(budget, estimatedBytes, hasPrior)) {
        return null
      }
    }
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
  let excerptItem: AgentJournalRenderItem | null = null
  let excerptBytes = 0
  if (budget) {
    excerptItem = hydrateJournalItemOwner(storedOutputExcerptItem(parsed), row.item_owner_json)
    excerptBytes = Buffer.byteLength(JSON.stringify(excerptItem), 'utf8')
    if (!fitsReplyBudget(budget, excerptBytes, hasPrior)) {
      return null
    }
  }
  const owned = hydrateJournalItemOwner(parsed, row.item_owner_json)
  const blob =
    row.output_blob instanceof Uint8Array
      ? row.output_blob
      : loadStoredOutputBlob(db, prefix, owned)
  const hydrated = hydrateJournalItemOutputBounded(owned, blob, MAX_INLINE_STORED_JSON_BYTES)
  if (hydrated.status === 'exceeds-bound') {
    const item = excerptItem ?? storedOutputExcerptItem(owned)
    if (budget && !consumeReplyBudget(budget, excerptBytes, hasPrior)) {
      return null
    }
    return { item, taken: { field: bounds.field, bytes: bounds.maxTextBytes } }
  }
  const item = hydrated.item
  const taken = hydrated.status === 'hydrated' ? cutStoredContinuedField(item, restoredBytes) : null
  if (
    budget &&
    !consumeReplyBudget(budget, Buffer.byteLength(JSON.stringify(item), 'utf8'), hasPrior)
  ) {
    return null
  }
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

/** A text restored from its row's blob is cut as EXPORT_PAYLOAD cuts an inline one. */
function cutStoredContinuedField(
  item: AgentJournalRenderItem,
  /** The restored row's UTF-8 JSON, which is what octet_length measures for an inline row. */
  restoredBytes: number | null
): Pick<JournalContinuedPayload, 'field' | 'bytes'> | null {
  if (restoredBytes !== null && restoredBytes <= CONTINUED_ROW_BYTES) {
    return null
  }
  const field = item.body.kind === 'diff' ? 'patch' : 'output'
  const payload = continuedPayload(item, field)
  if (!payload) {
    return null
  }
  const text = Buffer.from(payload.head, 'utf8')
  // A marker from before recorded lengths is measured on the restored item.
  if (
    text.length <= CONTINUED_TEXT_BYTES ||
    (restoredBytes === null &&
      Buffer.byteLength(JSON.stringify(item), 'utf8') <= CONTINUED_ROW_BYTES)
  ) {
    return null
  }
  payload.head = `${text.subarray(0, EXCERPT_BYTES).toString('utf8')}\n…\n${text.subarray(-EXCERPT_BYTES).toString('utf8')}`
  return { field, bytes: text.length }
}

function takeContinuedField(
  item: AgentJournalRenderItem
): Pick<JournalContinuedPayload, 'field' | 'bytes'> | null {
  const { body } = item
  const payload = body.kind === 'tool-call' ? body.output : body.kind === 'diff' ? body.patch : null
  if (!payload || !('continued' in payload)) {
    return null
  }
  const bytes = Number(payload.continued)
  delete payload.continued
  return { field: body.kind === 'diff' ? 'patch' : 'output', bytes }
}
