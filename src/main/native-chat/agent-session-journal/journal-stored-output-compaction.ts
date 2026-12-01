import type Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../agent-session-wire/publication/history/agent-session-item-presentation-contract'
import { journalDomainItemWire } from './journal-domain-item-wire'
import { capJournalToolOutput, JOURNAL_TOOL_OUTPUT_CAP_BYTES } from './journal-tool-output-cap'
import {
  hasJournalStoredOutput,
  hydrateJournalItemOutput,
  journalStoredOutputMarker,
  journalStoredOutputWrites,
  MAX_STORED_TEXT_BYTES,
  storeJournalItemOutput
} from './journal-stored-output'

/** The last rowid examined; rows appended later are picked up, rows behind it are never rescanned. */
export const JOURNAL_STORED_OUTPUT_CURSOR = 'journal.stored-output.v2.cursor'

// Each page is one writer transaction: bounded rows scanned, inspected, rewritten, bytes and time.
const SCAN_ROWS = 512
const INSPECT_ROWS = 128
const PAGE_ROWS = 32
const PAGE_BYTES = 512 * 1024
const PAGE_MS = 5
const MIN_ROW_BYTES = 512

export type JournalStoredOutputCompaction = {
  kind: 'stored-output-compaction'
  more: boolean
  /** Row exceeding the writer slice byte bound; prepared on a reader before a bounded commit. */
  oversizedRowId?: number
}

export function storedOutputPayloadText(item: AgentJournalRenderItem): string | undefined {
  return item.body.kind === 'tool-call'
    ? item.body.output?.head
    : item.body.kind === 'diff'
      ? item.body.patch.head
      : undefined
}

export function stripStoredOutputPreview(
  item: AgentJournalRenderItem,
  jsonBytes?: number
): AgentJournalRenderItem {
  const info = journalStoredOutputMarker(item)
  if (!info) {
    return item
  }
  const nextJsonBytes = info.marker.jsonBytes ?? jsonBytes
  if (info.payload.head === '' && nextJsonBytes === info.marker.jsonBytes) {
    return item
  }
  const stored = {
    head: '',
    byteLength: info.payload.byteLength,
    digest: info.payload.digest,
    truncated: true,
    stored: {
      truncated: info.marker.truncated,
      ...(nextJsonBytes !== undefined ? { jsonBytes: nextJsonBytes } : {})
    }
  }
  return item.body.kind === 'tool-call'
    ? { ...item, body: { ...item.body, output: stored } }
    : item.body.kind === 'diff'
      ? { ...item, body: { ...item.body, patch: stored } }
      : item
}

export function storeVerifiedOutput(
  item: AgentJournalRenderItem
): { payload: string; blob: Buffer } | null {
  const stored = storeJournalItemOutput(item)
  if (!stored) {
    return null
  }
  const payload = JSON.stringify(stored.item)
  const restored = hydrateJournalItemOutput(JSON.parse(payload), stored.blob)
  if (storedOutputPayloadText(restored) !== storedOutputPayloadText(item)) {
    throw new Error('stored tool output did not read back as written')
  }
  return { payload, blob: stored.blob }
}

export function storedOutputMayExceedCap(item: AgentJournalRenderItem): boolean {
  const info = journalStoredOutputMarker(item)
  if (!info || item.body.kind !== 'tool-call' || item.body.state === 'running') {
    return false
  }
  return info.marker.jsonBytes !== undefined
    ? info.marker.jsonBytes - 2 > JOURNAL_TOOL_OUTPUT_CAP_BYTES
    : info.marker.truncated || info.payload.byteLength > JOURNAL_TOOL_OUTPUT_CAP_BYTES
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
      'UPDATE journal_items SET payload_json=?, wire_bytes=?, wire_json=?, detail_json=?, output_blob=? WHERE rowid=?'
    ),
    updateCappedNoWire: db.prepare(
      'UPDATE journal_items SET payload_json=?, detail_json=?, output_blob=? WHERE rowid=?'
    )
  }
}

type CompactionStatements = ReturnType<typeof prepareStatements>

function writeCappedRow(
  stmts: CompactionStatements,
  rowid: number,
  wireVersion: number | null,
  capped: AgentJournalRenderItem
): void {
  const cappedPayload = JSON.stringify(capped)
  const stored = storeVerifiedOutput(capped)
  const wire = journalDomainItemWire(capped, cappedPayload)
  const payload = stored ? stored.payload : cappedPayload
  const blob = stored ? stored.blob : null
  if (wireVersion === AGENT_SESSION_ITEM_WIRE_VERSION) {
    const wireBytes = stored
      ? (wire.wireBytes ?? Buffer.byteLength(cappedPayload, 'utf8'))
      : wire.wireBytes
    stmts.updateCappedWire.run(payload, wireBytes, wire.wireJson, wire.detailJson, blob, rowid)
    return
  }
  stmts.updateCappedNoWire.run(payload, wire.detailJson, blob, rowid)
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
    writeCappedRow(stmts, rowid, wireVersion, capped)
    return true
  }
  const stored = storeVerifiedOutput(item)
  if (!stored) {
    return false
  }
  if (wireVersion === AGENT_SESSION_ITEM_WIRE_VERSION) {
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
  wireVersion: number | null
): boolean {
  const row = stmts.selectStoredPayload.get(rowid)
  if (!row) {
    return false
  }
  const item: AgentJournalRenderItem = JSON.parse(String(row.payload_json))
  const info = journalStoredOutputMarker(item)
  if (!info) {
    return false
  }
  const mayExceedCap = storedOutputMayExceedCap(item)
  if (!mayExceedCap && info.payload.head === '') {
    return false
  }
  // Validate output_blob before stripping any surviving inline preview so corrupt blobs keep fallback text.
  const blobRow = stmts.selectBlob.get(rowid)
  const blob = blobRow?.output_blob instanceof Uint8Array ? blobRow.output_blob : null
  const hydrated = hydrateJournalItemOutput(item, blob)
  if (hasJournalStoredOutput(hydrated)) {
    return false
  }
  const capped = mayExceedCap ? capJournalToolOutput(hydrated, undefined) : hydrated
  if (capped === hydrated) {
    const text = storedOutputPayloadText(hydrated)
    const jsonBytes =
      info.marker.jsonBytes ??
      (text !== undefined ? Buffer.byteLength(JSON.stringify(text), 'utf8') : undefined)
    const stripped = stripStoredOutputPreview(item, jsonBytes)
    if (stripped === item) {
      return false
    }
    stmts.updatePayload.run(JSON.stringify(stripped), rowid)
    return true
  }
  writeCappedRow(stmts, rowid, wireVersion, capped)
  return true
}

export function saveStoredOutputCursor(db: Database.Database, cursor: number): void {
  db.prepare(`INSERT INTO agent_session_store_meta(key,value) VALUES(?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(
    JOURNAL_STORED_OUTPUT_CURSOR,
    String(cursor)
  )
}

/**
 * Compacts inline tool outputs and diffs into compressed row blobs, strips duplicate inline
 * previews from verified stored-output rows, and retroactively enforces the 64 KiB tool-output cap.
 * Rows exceeding `PAGE_BYTES` are handed off via `oversizedRowId` so the writer stays bounded.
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
    const inline = Boolean(header.inline)
    const wireVersion = header.wire_version === null ? null : Number(header.wire_version)
    const payloadBytes = Number(header.bytes)
    const skip =
      (header.kind !== 'tool-call' && header.kind !== 'diff') ||
      (wireVersion !== AGENT_SESSION_ITEM_WIRE_VERSION && wireVersion !== null) ||
      (inline &&
        (header.lifecycle_state === 'running' ||
          payloadBytes < MIN_ROW_BYTES ||
          (header.kind === 'diff' && payloadBytes > MAX_STORED_TEXT_BYTES * 2)))
    if (skip) {
      scanned++
      cursor = Number(header.rowid)
      continue
    }
    const size = payloadBytes + Number(header.blob_bytes)
    if (size > PAGE_BYTES) {
      more = true
      oversizedRowId = Number(header.rowid)
      break
    }
    if (inspected > 0 && bytes + size > PAGE_BYTES) {
      more = true
      break
    }
    scanned++
    cursor = Number(header.rowid)
    inspected++
    bytes += size
    try {
      if (
        inline
          ? compactInlineRow(stmts, cursor, wireVersion)
          : compactStoredRow(stmts, cursor, wireVersion)
      ) {
        rows++
      }
    } catch (error) {
      console.warn('[agent-session-journal] kept a saved tool output as-is', error)
    }
  }
  more ||= scanned === SCAN_ROWS
  saveStoredOutputCursor(db, cursor)
  return oversizedRowId !== undefined
    ? { kind: 'stored-output-compaction', more, oversizedRowId }
    : { kind: 'stored-output-compaction', more }
}
