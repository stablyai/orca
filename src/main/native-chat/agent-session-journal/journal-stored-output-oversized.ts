import type Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../agent-session-wire/publication/history/agent-session-item-presentation-contract'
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
  JOURNAL_STORED_OUTPUT_CURSOR,
  saveStoredOutputCursor,
  storedOutputMayExceedCap,
  storedOutputPayloadText,
  storeVerifiedOutput,
  stripStoredOutputPreview,
  type JournalStoredOutputCompaction
} from './journal-stored-output-compaction'

// Rows above this size are capped directly in SQLite via edge slices so JS never parses >16 MiB.
const MAX_READER_PARSE_BYTES = 16 * 1024 * 1024
// Extra edge margin past half the 64 KiB cap so UTF-8 boundary cuts never reach kept bytes.
const SQLITE_EDGE_SLICE_BYTES = JOURNAL_TOOL_OUTPUT_CAP_BYTES / 2 + 64

export type JournalStoredOutputPreparedRow =
  | { kind: 'stored-output-prepared'; rowid: number; action: 'skip' }
  | {
      kind: 'stored-output-prepared'
      rowid: number
      revision: number
      action: 'update'
      payloadJson: string
      wireVersion: number | null
      wireBytes: number | null
      wireJson: string | null
      detailJson: string | null
      outputBlob: Uint8Array | null
      updateWireColumns: boolean
    }

function skipped(rowid: number): JournalStoredOutputPreparedRow {
  return { kind: 'stored-output-prepared', rowid, action: 'skip' }
}

function preparedUpdate(
  rowid: number,
  revision: number,
  payloadJson: string,
  wireVersion: number | null,
  extras: {
    wireBytes?: number | null
    wireJson?: string | null
    detailJson?: string | null
    outputBlob?: Uint8Array | null
    updateWireColumns?: boolean
  } = {}
): JournalStoredOutputPreparedRow {
  return {
    kind: 'stored-output-prepared',
    rowid,
    revision,
    action: 'update',
    payloadJson,
    wireVersion,
    wireBytes: extras.wireBytes ?? null,
    wireJson: extras.wireJson ?? null,
    detailJson: extras.detailJson ?? null,
    outputBlob: extras.outputBlob ?? null,
    updateWireColumns: extras.updateWireColumns ?? false
  }
}

function preparedCappedUpdate(
  rowid: number,
  revision: number,
  wireVersion: number | null,
  capped: AgentJournalRenderItem
): JournalStoredOutputPreparedRow {
  const cappedPayload = JSON.stringify(capped)
  const stored = storeVerifiedOutput(capped)
  const wire = journalDomainItemWire(capped, cappedPayload)
  const isCurrentWire = wireVersion === AGENT_SESSION_ITEM_WIRE_VERSION
  const wireBytes = isCurrentWire
    ? stored
      ? (wire.wireBytes ?? Buffer.byteLength(cappedPayload, 'utf8'))
      : wire.wireBytes
    : null
  return preparedUpdate(rowid, revision, stored ? stored.payload : cappedPayload, wireVersion, {
    wireBytes,
    wireJson: isCurrentWire ? wire.wireJson : null,
    detailJson: wire.detailJson,
    outputBlob: stored ? stored.blob : null,
    updateWireColumns: true
  })
}

function prepareHugeInlineToolRow(
  db: Database.Database,
  rowid: number,
  revision: number,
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
    .get(SQLITE_EDGE_SLICE_BYTES, SQLITE_EDGE_SLICE_BYTES, rowid)
  if (
    !sliced ||
    sliced.head_type !== 'text' ||
    sliced.stored_type !== null ||
    Number(sliced.shell_bytes) > MAX_READER_PARSE_BYTES ||
    Number(sliced.head_bytes) <= JOURNAL_TOOL_OUTPUT_CAP_BYTES
  ) {
    return skipped(rowid)
  }
  const shell: AgentJournalRenderItem = JSON.parse(String(sliced.shell_json))
  if (
    shell.body.kind !== 'tool-call' ||
    shell.body.state === 'running' ||
    !shell.body.output ||
    hasJournalStoredOutput(shell)
  ) {
    return skipped(rowid)
  }
  const head = capJournalToolOutputEdges(
    String(sliced.head_prefix),
    String(sliced.head_suffix),
    shell.body.output.byteLength
  )
  return preparedCappedUpdate(rowid, revision, wireVersion, {
    ...shell,
    body: { ...shell.body, output: { ...shell.body.output, head, truncated: true } }
  })
}

function prepareOversizedInline(
  db: Database.Database,
  rowid: number,
  revision: number,
  kind: string,
  wireVersion: number | null,
  existingWireBytes: unknown,
  payloadBytes: number
): JournalStoredOutputPreparedRow {
  const skip = skipped(rowid)
  if (payloadBytes > MAX_READER_PARSE_BYTES) {
    return kind === 'tool-call' ? prepareHugeInlineToolRow(db, rowid, revision, wireVersion) : skip
  }
  const row = db.prepare('SELECT payload_json FROM journal_items WHERE rowid=?').get(rowid)
  if (!row) {
    return skip
  }
  const rawPayload = String(row.payload_json)
  const item: AgentJournalRenderItem = JSON.parse(rawPayload)
  if (hasJournalStoredOutput(item)) {
    return skip
  }
  const capped = capJournalToolOutput(item, undefined)
  if (capped !== item) {
    return preparedCappedUpdate(rowid, revision, wireVersion, capped)
  }
  const stored = storeVerifiedOutput(item)
  if (!stored) {
    return skip
  }
  const wireBytes =
    wireVersion === AGENT_SESSION_ITEM_WIRE_VERSION
      ? existingWireBytes === null
        ? Buffer.byteLength(rawPayload, 'utf8')
        : Number(existingWireBytes)
      : null
  return preparedUpdate(rowid, revision, stored.payload, wireVersion, {
    wireBytes,
    outputBlob: stored.blob
  })
}

/**
 * Prepares one oversized (>512 KiB) row on a read-only connection so the shared writer transaction
 * never blocks on multi-megabyte JSON parsing, decompression, or zstd recompression.
 */
export function prepareOversizedStoredOutputRow(
  db: Database.Database,
  rowid: number
): JournalStoredOutputPreparedRow {
  const skip = skipped(rowid)
  const header = db
    .prepare(
      `SELECT revision, kind, lifecycle_state, wire_version, wire_bytes,
        octet_length(output_blob) IS NULL AS inline,
        octet_length(payload_json) AS bytes
      FROM journal_items WHERE rowid=?`
    )
    .get(rowid)
  if (!header) {
    return skip
  }
  const revision = Number(header.revision)
  const kind = String(header.kind)
  const inline = Boolean(header.inline)
  const wireVersion = header.wire_version === null ? null : Number(header.wire_version)
  const payloadBytes = Number(header.bytes)
  if (
    (kind !== 'tool-call' && kind !== 'diff') ||
    (wireVersion !== AGENT_SESSION_ITEM_WIRE_VERSION && wireVersion !== null) ||
    (inline &&
      (header.lifecycle_state === 'running' ||
        (kind === 'diff' && payloadBytes > MAX_STORED_TEXT_BYTES * 2)))
  ) {
    return skip
  }
  try {
    if (inline) {
      return prepareOversizedInline(
        db,
        rowid,
        revision,
        kind,
        wireVersion,
        header.wire_bytes,
        payloadBytes
      )
    }
    const row = db
      .prepare('SELECT payload_json, output_blob FROM journal_items WHERE rowid=?')
      .get(rowid)
    if (!row) {
      return skip
    }
    const item: AgentJournalRenderItem = JSON.parse(String(row.payload_json))
    const info = journalStoredOutputMarker(item)
    if (!info) {
      return skip
    }
    const mayExceedCap = storedOutputMayExceedCap(item)
    if (!mayExceedCap && info.payload.head === '') {
      return skip
    }
    const blob = row.output_blob instanceof Uint8Array ? row.output_blob : null
    const hydrated = hydrateJournalItemOutput(item, blob)
    if (hasJournalStoredOutput(hydrated)) {
      return skip
    }
    const capped = mayExceedCap ? capJournalToolOutput(hydrated, undefined) : hydrated
    if (capped === hydrated) {
      const text = storedOutputPayloadText(hydrated)
      const jsonBytes =
        info.marker.jsonBytes ??
        (text !== undefined ? Buffer.byteLength(JSON.stringify(text), 'utf8') : undefined)
      const stripped = stripStoredOutputPreview(item, jsonBytes)
      return stripped === item
        ? skip
        : preparedUpdate(rowid, revision, JSON.stringify(stripped), wireVersion)
    }
    return preparedCappedUpdate(rowid, revision, wireVersion, capped)
  } catch (error) {
    console.warn('[agent-session-journal] kept an oversized tool output as-is', error)
    return skip
  }
}

/** Commits a reader-prepared oversized-row update with a revision guard and advances the cursor. */
export function commitPreparedStoredOutputRow(
  db: Database.Database,
  prepared: JournalStoredOutputPreparedRow,
  writes = journalStoredOutputWrites()
): JournalStoredOutputCompaction {
  if (!writes) {
    return { kind: 'stored-output-compaction', more: false }
  }
  if (prepared.action === 'update') {
    const curWire = prepared.wireVersion === AGENT_SESSION_ITEM_WIRE_VERSION
    const cols: [string, string | number | Uint8Array | null][] = [
      ['payload_json', prepared.payloadJson]
    ]
    if (prepared.updateWireColumns) {
      if (curWire) {
        cols.push(['wire_bytes', prepared.wireBytes], ['wire_json', prepared.wireJson])
      }
      cols.push(['detail_json', prepared.detailJson], ['output_blob', prepared.outputBlob])
    } else if (prepared.outputBlob !== null) {
      if (curWire) {
        cols.push(['wire_bytes', prepared.wireBytes])
      }
      cols.push(['output_blob', prepared.outputBlob])
    }
    const sets = cols.map(([col]) => `${col}=?`).join(',')
    db.prepare(`UPDATE journal_items SET ${sets} WHERE rowid=? AND revision=?`).run(
      ...cols.map(([, val]) => val),
      prepared.rowid,
      prepared.revision
    )
  }
  const saved = db
    .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
    .get(JOURNAL_STORED_OUTPUT_CURSOR)
  saveStoredOutputCursor(db, Math.max(saved ? Number(saved.value) : 0, prepared.rowid))
  return { kind: 'stored-output-compaction', more: true }
}
