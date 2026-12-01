import type Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { journalDomainItemWire } from './journal-domain-item-wire'
import { capJournalToolOutput } from './journal-tool-output-cap'
import {
  hasJournalStoredOutput,
  hydrateJournalItemOutputBounded,
  journalStoredOutputMarker,
  journalStoredOutputWrites,
  MAX_STORED_TEXT_BYTES
} from './journal-stored-output'
import {
  hasStoredOutputWireCache,
  JOURNAL_STORED_OUTPUT_CURSOR,
  preparedStoredOutputBytes,
  saveStoredOutputCursor,
  STORED_OUTPUT_WRITER_MAX_BYTES,
  storedOutputMayExceedCap,
  storedOutputPayloadText,
  storeVerifiedOutput,
  stripStoredOutputPreview
} from './journal-stored-output-rewrite'

export { JOURNAL_STORED_OUTPUT_CURSOR }

// Each page is one writer transaction: bounded rows scanned, inspected, rewritten, bytes and time.
const SCAN_ROWS = 512
const INSPECT_ROWS = 128
const PAGE_ROWS = 32
const PAGE_MS = 5
const MIN_ROW_BYTES = 512

export type JournalStoredOutputCompaction = {
  kind: 'stored-output-compaction'
  more: boolean
  /** Row exceeding the writer slice byte bound; prepared on a reader before a bounded commit. */
  oversizedRowId?: number
}

function prepareStatements(db: Database.Database) {
  return {
    selectInline: db.prepare('SELECT payload_json, wire_bytes FROM journal_items WHERE rowid=?'),
    selectStoredPayload: db.prepare('SELECT payload_json FROM journal_items WHERE rowid=?'),
    selectBlob: db.prepare('SELECT output_blob FROM journal_items WHERE rowid=?'),
    updatePayload: db.prepare('UPDATE journal_items SET payload_json=? WHERE rowid=?'),
    updateStoredWire: db.prepare(
      'UPDATE journal_items SET payload_json=?, wire_bytes=?, output_blob=? WHERE rowid=?'
    ),
    updateStoredNoWire: db.prepare(
      'UPDATE journal_items SET payload_json=?, output_blob=? WHERE rowid=?'
    ),
    updateCappedWire: db.prepare(
      'UPDATE journal_items SET payload_json=?, wire_version=?, wire_bytes=?, wire_json=?, wire_blob=?, detail_json=?, output_blob=? WHERE rowid=?'
    ),
    updateCappedNoWire: db.prepare(
      'UPDATE journal_items SET payload_json=?, detail_json=?, output_blob=? WHERE rowid=?'
    )
  }
}

type CompactionStatements = ReturnType<typeof prepareStatements>
type StoredRowOutcome =
  | { status: 'changed' | 'unchanged'; workBytes: number }
  | { status: 'oversized' }
  | { status: 'defer' }

function writeCappedRow(
  stmts: CompactionStatements,
  rowid: number,
  wireVersion: number | null,
  capped: AgentJournalRenderItem
): boolean {
  const cappedPayload = JSON.stringify(capped)
  const stored = storeVerifiedOutput(capped)
  const wire = journalDomainItemWire(capped, cappedPayload)
  const payload = stored ? stored.payload : cappedPayload
  const blob = stored ? stored.blob : null
  const updateWire = hasStoredOutputWireCache(wireVersion)
  const updateBytes = preparedStoredOutputBytes({
    payloadJson: payload,
    wireJson: updateWire ? wire.wireJson : null,
    wireBlob: updateWire ? wire.wireBlob : null,
    detailJson: wire.detailJson,
    outputBlob: blob
  })
  if (updateBytes > STORED_OUTPUT_WRITER_MAX_BYTES) {
    return false
  }
  if (updateWire) {
    const wireBytes = stored
      ? (wire.wireBytes ?? Buffer.byteLength(cappedPayload, 'utf8'))
      : wire.wireBytes
    stmts.updateCappedWire.run(
      payload,
      wire.wireVersion,
      wireBytes,
      wire.wireJson,
      wire.wireBlob,
      wire.detailJson,
      blob,
      rowid
    )
    return true
  }
  stmts.updateCappedNoWire.run(payload, wire.detailJson, blob, rowid)
  return true
}

function compactInlineRow(
  stmts: CompactionStatements,
  rowid: number,
  wireVersion: number | null
): boolean {
  const row = stmts.selectInline.get(rowid)
  if (!row) {
    return false
  }
  const rawPayload = String(row.payload_json)
  const item: AgentJournalRenderItem = JSON.parse(rawPayload)
  if (hasJournalStoredOutput(item)) {
    return false
  }
  const capped = capJournalToolOutput(item, undefined)
  if (capped !== item) {
    return writeCappedRow(stmts, rowid, wireVersion, capped)
  }
  const stored = storeVerifiedOutput(item)
  if (!stored) {
    return false
  }
  if (hasStoredOutputWireCache(wireVersion)) {
    const wireBytes =
      row.wire_bytes === null ? Buffer.byteLength(rawPayload, 'utf8') : Number(row.wire_bytes)
    stmts.updateStoredWire.run(stored.payload, wireBytes, stored.blob, rowid)
    return true
  }
  stmts.updateStoredNoWire.run(stored.payload, stored.blob, rowid)
  return true
}

function compactStoredRow(
  stmts: CompactionStatements,
  rowid: number,
  wireVersion: number | null,
  payloadBytes: number,
  blobBytes: number,
  remainingBytes: number
): StoredRowOutcome {
  const row = stmts.selectStoredPayload.get(rowid)
  if (!row) {
    return { status: 'unchanged', workBytes: payloadBytes }
  }
  const item: AgentJournalRenderItem = JSON.parse(String(row.payload_json))
  const info = journalStoredOutputMarker(item)
  if (!info) {
    return { status: 'unchanged', workBytes: payloadBytes }
  }
  const mayExceedCap = storedOutputMayExceedCap(item)
  // Already stripped and provably <= 64 KiB: skip before reading output_blob or handing off.
  if (!mayExceedCap && info.payload.head === '') {
    return { status: 'unchanged', workBytes: payloadBytes }
  }
  const expandedJsonBytes = info.marker.jsonBytes ?? info.payload.byteLength * 6 + 2
  const workBytes = payloadBytes + blobBytes + expandedJsonBytes
  if (workBytes > STORED_OUTPUT_WRITER_MAX_BYTES) {
    return { status: 'oversized' }
  }
  if (workBytes > remainingBytes) {
    return { status: 'defer' }
  }
  const blobRow = stmts.selectBlob.get(rowid)
  const blob = blobRow?.output_blob instanceof Uint8Array ? blobRow.output_blob : null
  const hydrated = hydrateJournalItemOutputBounded(item, blob, STORED_OUTPUT_WRITER_MAX_BYTES)
  if (hydrated.status === 'exceeds-bound') {
    return { status: 'oversized' }
  }
  if (hydrated.status === 'unreadable') {
    return { status: 'unchanged', workBytes }
  }
  const capped = mayExceedCap ? capJournalToolOutput(hydrated.item, undefined) : hydrated.item
  if (capped === hydrated.item) {
    const text = storedOutputPayloadText(hydrated.item)
    const jsonBytes =
      info.marker.jsonBytes ??
      (text !== undefined ? Buffer.byteLength(JSON.stringify(text), 'utf8') : undefined)
    const stripped = stripStoredOutputPreview(item, jsonBytes)
    if (stripped === item) {
      return { status: 'unchanged', workBytes }
    }
    stmts.updatePayload.run(JSON.stringify(stripped), rowid)
    return { status: 'changed', workBytes }
  }
  return {
    status: writeCappedRow(stmts, rowid, wireVersion, capped) ? 'changed' : 'unchanged',
    workBytes
  }
}

/**
 * Compacts inline tool outputs and diffs into compressed row blobs, strips duplicate inline
 * previews from verified stored-output rows, and retroactively enforces the 64 KiB tool-output cap.
 * Rows exceeding `STORED_OUTPUT_WRITER_MAX_BYTES` (including expanded blob JSON) hand off to a reader.
 */
export function compactJournalStoredOutputPage(
  db: Database.Database,
  writes = journalStoredOutputWrites()
): JournalStoredOutputCompaction {
  if (!writes) {
    return { kind: 'stored-output-compaction', more: false }
  }
  const started = performance.now()
  const saved = db
    .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
    .get(JOURNAL_STORED_OUTPUT_CURSOR)
  let cursor = saved ? Number(saved.value) : 0
  const stmts = prepareStatements(db)
  const headers = db
    .prepare(`SELECT rowid, kind, lifecycle_state, wire_version,
      octet_length(output_blob) IS NULL AS inline,
      octet_length(payload_json) AS bytes,
      COALESCE(octet_length(output_blob), 0) AS blob_bytes
      FROM journal_items WHERE rowid>? ORDER BY rowid LIMIT ?`)
    .iterate(cursor, SCAN_ROWS)
  let scanned = 0
  let inspected = 0
  let rows = 0
  let bytes = 0
  let more = false
  let oversizedRowId: number | undefined
  for (const header of headers) {
    if (
      rows >= PAGE_ROWS ||
      inspected >= INSPECT_ROWS ||
      (scanned > 0 && performance.now() - started >= PAGE_MS)
    ) {
      more = true
      break
    }
    const rowid = Number(header.rowid)
    const inline = Boolean(header.inline)
    const wireVersion = header.wire_version === null ? null : Number(header.wire_version)
    const payloadBytes = Number(header.bytes)
    const skip =
      (header.kind !== 'tool-call' && header.kind !== 'diff') ||
      (!hasStoredOutputWireCache(wireVersion) && wireVersion !== null) ||
      (inline &&
        (header.lifecycle_state === 'running' ||
          payloadBytes < MIN_ROW_BYTES ||
          (header.kind === 'diff' && payloadBytes > MAX_STORED_TEXT_BYTES * 2)))
    if (skip) {
      scanned++
      cursor = rowid
      continue
    }
    if (payloadBytes > STORED_OUTPUT_WRITER_MAX_BYTES) {
      more = true
      oversizedRowId = rowid
      break
    }
    if (inspected > 0 && bytes + payloadBytes > STORED_OUTPUT_WRITER_MAX_BYTES) {
      more = true
      break
    }
    if (inline) {
      scanned++
      cursor = rowid
      inspected++
      bytes += payloadBytes
      try {
        if (compactInlineRow(stmts, rowid, wireVersion)) {
          rows++
        }
      } catch (error) {
        console.warn('[agent-session-journal] kept a saved tool output as-is', error)
      }
      continue
    }
    const remaining =
      inspected > 0 ? STORED_OUTPUT_WRITER_MAX_BYTES - bytes : STORED_OUTPUT_WRITER_MAX_BYTES
    let outcome: StoredRowOutcome
    try {
      outcome = compactStoredRow(
        stmts,
        rowid,
        wireVersion,
        payloadBytes,
        Number(header.blob_bytes),
        remaining
      )
    } catch (error) {
      console.warn('[agent-session-journal] kept a saved tool output as-is', error)
      outcome = { status: 'unchanged', workBytes: payloadBytes }
    }
    if (outcome.status === 'oversized' || outcome.status === 'defer') {
      more = true
      if (outcome.status === 'oversized') {
        oversizedRowId = rowid
      }
      break
    }
    scanned++
    cursor = rowid
    inspected++
    bytes += outcome.workBytes
    if (outcome.status === 'changed') {
      rows++
    }
  }
  more ||= scanned === SCAN_ROWS
  saveStoredOutputCursor(db, cursor)
  return oversizedRowId !== undefined
    ? { kind: 'stored-output-compaction', more, oversizedRowId }
    : { kind: 'stored-output-compaction', more }
}
