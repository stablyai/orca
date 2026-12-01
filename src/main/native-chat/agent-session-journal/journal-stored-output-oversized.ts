import type Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { journalDomainItemWire } from './journal-domain-item-wire'
import {
  capJournalToolOutput,
  capJournalToolOutputEdges,
  JOURNAL_TOOL_OUTPUT_CAP_BYTES
} from './journal-tool-output-cap'
import {
  hasJournalStoredOutput,
  hydrateJournalItemOutput,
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
  stripStoredOutputPreview,
  type JournalStoredOutputPreparedRow,
  type StoredOutputRowIdentity
} from './journal-stored-output-rewrite'
import type { JournalStoredOutputCompaction } from './journal-stored-output-compaction'

export type { JournalStoredOutputPreparedRow }

// Rows above this size are capped directly in SQLite via edge slices so JS never parses >16 MiB.
const MAX_READER_PARSE_BYTES = 16 * 1024 * 1024
// Extra edge margin past half the 64 KiB cap so UTF-8 boundary cuts never reach kept bytes.
const SQLITE_EDGE_SLICE_BYTES = JOURNAL_TOOL_OUTPUT_CAP_BYTES / 2 + 64

function skipped(rowid: number): JournalStoredOutputPreparedRow {
  return { kind: 'stored-output-prepared', rowid, action: 'skip' }
}

function preparedUpdate(
  id: StoredOutputRowIdentity,
  payloadJson: string,
  wireVersion: number | null,
  extras: {
    wireBytes?: number | null
    wireJson?: string | null
    wireBlob?: Uint8Array | null
    detailJson?: string | null
    outputBlob?: Uint8Array | null
    updateWireColumns?: boolean
  } = {}
): JournalStoredOutputPreparedRow {
  const row: Extract<JournalStoredOutputPreparedRow, { action: 'update' }> = {
    kind: 'stored-output-prepared',
    ...id,
    action: 'update',
    payloadJson,
    wireVersion,
    wireBytes: extras.wireBytes ?? null,
    wireJson: extras.wireJson ?? null,
    wireBlob: extras.wireBlob ?? null,
    detailJson: extras.detailJson ?? null,
    outputBlob: extras.outputBlob ?? null,
    updateWireColumns: extras.updateWireColumns ?? false
  }
  return preparedStoredOutputBytes(row) > STORED_OUTPUT_WRITER_MAX_BYTES ? skipped(id.rowid) : row
}

function preparedCappedUpdate(
  id: StoredOutputRowIdentity,
  wireVersion: number | null,
  capped: AgentJournalRenderItem
): JournalStoredOutputPreparedRow {
  const cappedPayload = JSON.stringify(capped)
  const stored = storeVerifiedOutput(capped)
  const wire = journalDomainItemWire(capped, cappedPayload)
  const isCurrentWire = hasStoredOutputWireCache(wireVersion)
  return preparedUpdate(
    id,
    stored ? stored.payload : cappedPayload,
    isCurrentWire ? wire.wireVersion : wireVersion,
    {
      wireBytes: isCurrentWire
        ? stored
          ? (wire.wireBytes ?? Buffer.byteLength(cappedPayload, 'utf8'))
          : wire.wireBytes
        : null,
      wireJson: isCurrentWire ? wire.wireJson : null,
      wireBlob: isCurrentWire ? wire.wireBlob : null,
      detailJson: wire.detailJson,
      outputBlob: stored ? stored.blob : null,
      updateWireColumns: true
    }
  )
}

function prepareHugeInlineToolRow(
  db: Database.Database,
  id: StoredOutputRowIdentity,
  wireVersion: number | null
): JournalStoredOutputPreparedRow {
  const sliced = db
    .prepare(
      `SELECT
        json_type(payload_json, '$.body.output.head') AS head_type,
        json_type(payload_json, '$.body.output.stored') AS stored_type,
        json_set(payload_json, '$.body.output.head', '') AS shell_json,
        octet_length(json_set(payload_json, '$.body.output.head', '')) AS shell_bytes,
        octet_length(CAST(json_extract(payload_json, '$.body.output.head') AS BLOB)) AS head_bytes,
        CAST(substr(CAST(json_extract(payload_json, '$.body.output.head') AS BLOB), 1, ?) AS TEXT) AS head_prefix,
        CAST(substr(CAST(json_extract(payload_json, '$.body.output.head') AS BLOB), -?) AS TEXT) AS head_suffix
      FROM journal_items WHERE rowid=?`
    )
    .get(SQLITE_EDGE_SLICE_BYTES, SQLITE_EDGE_SLICE_BYTES, id.rowid)
  if (
    !sliced ||
    sliced.head_type !== 'text' ||
    sliced.stored_type !== null ||
    Number(sliced.shell_bytes) > STORED_OUTPUT_WRITER_MAX_BYTES ||
    Number(sliced.head_bytes) <= JOURNAL_TOOL_OUTPUT_CAP_BYTES
  ) {
    return skipped(id.rowid)
  }
  const shell: AgentJournalRenderItem = JSON.parse(String(sliced.shell_json))
  if (
    shell.body.kind !== 'tool-call' ||
    shell.body.state === 'running' ||
    !shell.body.output ||
    hasJournalStoredOutput(shell)
  ) {
    return skipped(id.rowid)
  }
  const head = capJournalToolOutputEdges(
    String(sliced.head_prefix),
    String(sliced.head_suffix),
    shell.body.output.byteLength
  )
  return preparedCappedUpdate(id, wireVersion, {
    ...shell,
    body: { ...shell.body, output: { ...shell.body.output, head, truncated: true } }
  })
}

function prepareOversizedInline(
  db: Database.Database,
  id: StoredOutputRowIdentity,
  kind: string,
  wireVersion: number | null,
  existingWireBytes: unknown,
  payloadBytes: number
): JournalStoredOutputPreparedRow {
  if (payloadBytes > MAX_READER_PARSE_BYTES) {
    return kind === 'tool-call' ? prepareHugeInlineToolRow(db, id, wireVersion) : skipped(id.rowid)
  }
  const row = db.prepare('SELECT payload_json FROM journal_items WHERE rowid=?').get(id.rowid)
  if (!row) {
    return skipped(id.rowid)
  }
  const rawPayload = String(row.payload_json)
  const item: AgentJournalRenderItem = JSON.parse(rawPayload)
  if (hasJournalStoredOutput(item)) {
    return skipped(id.rowid)
  }
  const capped = capJournalToolOutput(item, undefined)
  if (capped !== item) {
    return preparedCappedUpdate(id, wireVersion, capped)
  }
  const stored = storeVerifiedOutput(item)
  if (!stored) {
    return skipped(id.rowid)
  }
  const wireBytes = hasStoredOutputWireCache(wireVersion)
    ? existingWireBytes === null
      ? Buffer.byteLength(rawPayload, 'utf8')
      : Number(existingWireBytes)
    : null
  return preparedUpdate(id, stored.payload, wireVersion, { wireBytes, outputBlob: stored.blob })
}

/**
 * Prepares one oversized (>512 KiB) row on a read-only connection so the shared writer transaction
 * never blocks on multi-megabyte JSON parsing, decompression, or zstd recompression.
 */
export function prepareOversizedStoredOutputRow(
  db: Database.Database,
  rowid: number
): JournalStoredOutputPreparedRow {
  const header = db
    .prepare(
      `SELECT session_id, epoch, item_id, revision, kind, lifecycle_state, wire_version, wire_bytes,
        octet_length(output_blob) IS NULL AS inline,
        octet_length(payload_json) AS bytes
      FROM journal_items WHERE rowid=?`
    )
    .get(rowid)
  if (!header) {
    return skipped(rowid)
  }
  const id: StoredOutputRowIdentity = {
    rowid,
    sessionId: String(header.session_id),
    epoch: String(header.epoch),
    itemId: String(header.item_id),
    revision: Number(header.revision)
  }
  const kind = String(header.kind)
  const inline = Boolean(header.inline)
  const wireVersion = header.wire_version === null ? null : Number(header.wire_version)
  const payloadBytes = Number(header.bytes)
  if (
    (kind !== 'tool-call' && kind !== 'diff') ||
    (!hasStoredOutputWireCache(wireVersion) && wireVersion !== null) ||
    (inline &&
      (header.lifecycle_state === 'running' ||
        (kind === 'diff' && payloadBytes > MAX_STORED_TEXT_BYTES * 2)))
  ) {
    return skipped(rowid)
  }
  try {
    if (inline) {
      return prepareOversizedInline(db, id, kind, wireVersion, header.wire_bytes, payloadBytes)
    }
    // Check payload_json before fetching output_blob so already-stripped rows read zero blob bytes.
    const row = db.prepare('SELECT payload_json FROM journal_items WHERE rowid=?').get(rowid)
    if (!row) {
      return skipped(rowid)
    }
    const item: AgentJournalRenderItem = JSON.parse(String(row.payload_json))
    const info = journalStoredOutputMarker(item)
    if (!info) {
      return skipped(rowid)
    }
    const mayExceedCap = storedOutputMayExceedCap(item)
    if (!mayExceedCap && info.payload.head === '') {
      return skipped(rowid)
    }
    const blobRow = db.prepare('SELECT output_blob FROM journal_items WHERE rowid=?').get(rowid)
    const blob = blobRow?.output_blob instanceof Uint8Array ? blobRow.output_blob : null
    const hydrated = hydrateJournalItemOutput(item, blob)
    if (hasJournalStoredOutput(hydrated)) {
      return skipped(rowid)
    }
    const capped = mayExceedCap ? capJournalToolOutput(hydrated, undefined) : hydrated
    if (capped === hydrated) {
      const text = storedOutputPayloadText(hydrated)
      const jsonBytes =
        info.marker.jsonBytes ??
        (text !== undefined ? Buffer.byteLength(JSON.stringify(text), 'utf8') : undefined)
      const stripped = stripStoredOutputPreview(item, jsonBytes)
      return stripped === item
        ? skipped(rowid)
        : preparedUpdate(id, JSON.stringify(stripped), wireVersion)
    }
    return preparedCappedUpdate(id, wireVersion, capped)
  } catch (error) {
    console.warn('[agent-session-journal] kept an oversized tool output as-is', error)
    return skipped(rowid)
  }
}

/** Commits a bounded reader-prepared update guarded by logical identity and revision. */
export function commitPreparedStoredOutputRow(
  db: Database.Database,
  prepared: JournalStoredOutputPreparedRow,
  writes = journalStoredOutputWrites()
): JournalStoredOutputCompaction {
  if (!writes) {
    return { kind: 'stored-output-compaction', more: false }
  }
  if (
    prepared.action === 'update' &&
    preparedStoredOutputBytes(prepared) <= STORED_OUTPUT_WRITER_MAX_BYTES
  ) {
    const curWire = hasStoredOutputWireCache(prepared.wireVersion)
    const cols: [string, string | number | Uint8Array | null][] = [
      ['payload_json', prepared.payloadJson]
    ]
    if (prepared.updateWireColumns) {
      if (curWire) {
        cols.push(
          ['wire_version', prepared.wireVersion],
          ['wire_bytes', prepared.wireBytes],
          ['wire_json', prepared.wireJson],
          ['wire_blob', prepared.wireBlob]
        )
      }
      cols.push(['detail_json', prepared.detailJson], ['output_blob', prepared.outputBlob])
    } else if (prepared.outputBlob !== null) {
      if (curWire) {
        cols.push(['wire_bytes', prepared.wireBytes])
      }
      cols.push(['output_blob', prepared.outputBlob])
    }
    const sets = cols.map(([col]) => `${col}=?`).join(',')
    db.prepare(
      `UPDATE journal_items SET ${sets} WHERE rowid=? AND session_id=? AND epoch=? AND item_id=? AND revision=?`
    ).run(
      ...cols.map(([, val]) => val),
      prepared.rowid,
      prepared.sessionId,
      prepared.epoch,
      prepared.itemId,
      prepared.revision
    )
  }
  const saved = db
    .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
    .get(JOURNAL_STORED_OUTPUT_CURSOR)
  saveStoredOutputCursor(db, Math.max(saved ? Number(saved.value) : 0, prepared.rowid))
  return { kind: 'stored-output-compaction', more: true }
}
