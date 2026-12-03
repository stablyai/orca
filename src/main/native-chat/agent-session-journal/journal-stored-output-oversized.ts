import type Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  journalItemReplaceableSizesFromRow,
  journalItemReplaceableSizesSql,
  type JournalItemReplaceableBytes
} from './journal-item-record-bytes'
import {
  capJournalToolOutput,
  capJournalToolOutputEdges,
  JOURNAL_TOOL_OUTPUT_CAP_BYTES
} from './journal-tool-output-cap'
import {
  hasJournalStoredOutput,
  hydrateJournalItemOutput,
  journalStoredOutputMarker,
  journalStoredOutputWrites
} from './journal-stored-output'
import {
  buildCappedStoredOutputColumns,
  buildPreparedStoredOutputUpdateColumns,
  hasStoredOutputWireCache,
  isStoredOutputEligibleHeader,
  JOURNAL_STORED_OUTPUT_CURSOR,
  preparedStoredOutputBytes,
  preparedStoredOutputRewriteBytes,
  saveStoredOutputCursor,
  STORED_OUTPUT_WRITER_MAX_BYTES,
  storedOutputMayExceedCap,
  storeVerifiedOutput,
  stripVerifiedStoredOutputPreview,
  type JournalStoredOutputPreparedRow,
  type StoredOutputRowIdentity
} from './journal-stored-output-rewrite'
import type { JournalStoredOutputCompaction } from './journal-stored-output-compaction'

export type { JournalStoredOutputPreparedRow }

// Rows above this size are capped directly in SQLite via edge slices so JS never parses >16 MiB.
const MAX_READER_PARSE_BYTES = 16 * 1024 * 1024
// Extra edge margin past half the 64 KiB cap so UTF-8 boundary cuts never reach kept bytes.
const SQLITE_EDGE_SLICE_BYTES = JOURNAL_TOOL_OUTPUT_CAP_BYTES / 2 + 64

const headerSqlByDb = new WeakMap<Database.Database, string>()
const commitSizesSqlByDb = new WeakMap<Database.Database, string>()

function oversizedHeaderSql(db: Database.Database): string {
  const cached = headerSqlByDb.get(db)
  if (cached !== undefined) {
    return cached
  }
  const sql = `SELECT session_id, epoch, item_id, revision, kind, lifecycle_state, wire_version, wire_bytes,
      octet_length(output_blob) IS NULL AS inline, ${journalItemReplaceableSizesSql(db)}
    FROM journal_items WHERE rowid=?`
  headerSqlByDb.set(db, sql)
  return sql
}

function commitSizesSql(db: Database.Database): string {
  const cached = commitSizesSqlByDb.get(db)
  if (cached !== undefined) {
    return cached
  }
  const sql = `SELECT ${journalItemReplaceableSizesSql(db)}
    FROM journal_items WHERE rowid=? AND session_id=? AND epoch=? AND item_id=? AND revision=?`
  commitSizesSqlByDb.set(db, sql)
  return sql
}

function skipped(rowid: number): JournalStoredOutputPreparedRow {
  return { kind: 'stored-output-prepared', rowid, action: 'skip' }
}

function preparedUpdate(
  id: StoredOutputRowIdentity,
  sizes: JournalItemReplaceableBytes,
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
  return preparedStoredOutputRewriteBytes(sizes, row) > STORED_OUTPUT_WRITER_MAX_BYTES
    ? skipped(id.rowid)
    : row
}

function preparedCappedUpdate(
  id: StoredOutputRowIdentity,
  sizes: JournalItemReplaceableBytes,
  wireVersion: number | null,
  capped: AgentJournalRenderItem
): JournalStoredOutputPreparedRow {
  const next = buildCappedStoredOutputColumns(capped, wireVersion)
  return preparedUpdate(id, sizes, next.payloadJson, next.wireVersion, {
    ...next,
    updateWireColumns: true
  })
}

function prepareHugeInlineToolRow(
  db: Database.Database,
  id: StoredOutputRowIdentity,
  sizes: JournalItemReplaceableBytes,
  wireVersion: number | null
): JournalStoredOutputPreparedRow {
  const sliced = db
    .prepare(
      `SELECT json_type(payload_json, '$.body.output.head') AS head_type,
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
  return preparedCappedUpdate(id, sizes, wireVersion, {
    ...shell,
    body: { ...shell.body, output: { ...shell.body.output, head, truncated: true } }
  })
}

function prepareOversizedInline(
  db: Database.Database,
  id: StoredOutputRowIdentity,
  sizes: JournalItemReplaceableBytes,
  kind: string,
  wireVersion: number | null,
  existingWireBytes: unknown
): JournalStoredOutputPreparedRow {
  if (sizes.payloadBytes > MAX_READER_PARSE_BYTES) {
    return kind === 'tool-call'
      ? prepareHugeInlineToolRow(db, id, sizes, wireVersion)
      : skipped(id.rowid)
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
    return preparedCappedUpdate(id, sizes, wireVersion, capped)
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
  return preparedUpdate(id, sizes, stored.payload, wireVersion, {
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
  const header = db.prepare(oversizedHeaderSql(db)).get(rowid)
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
  const sizes = journalItemReplaceableSizesFromRow(header)
  if (
    !isStoredOutputEligibleHeader(
      kind,
      wireVersion,
      inline,
      header.lifecycle_state,
      sizes.payloadBytes
    )
  ) {
    return skipped(rowid)
  }
  try {
    if (inline) {
      return prepareOversizedInline(db, id, sizes, kind, wireVersion, header.wire_bytes)
    }
    const row = db.prepare('SELECT payload_json FROM journal_items WHERE rowid=?').get(rowid)
    if (!row) {
      return skipped(rowid)
    }
    const item: AgentJournalRenderItem = JSON.parse(String(row.payload_json))
    const info = journalStoredOutputMarker(item)
    const mayExceedCap = info ? storedOutputMayExceedCap(item) : false
    if (!info || (!mayExceedCap && info.payload.head === '')) {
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
      const stripped = stripVerifiedStoredOutputPreview(item, hydrated)
      return stripped === item
        ? skipped(rowid)
        : preparedUpdate(id, sizes, JSON.stringify(stripped), wireVersion)
    }
    return preparedCappedUpdate(id, sizes, wireVersion, capped)
  } catch (error) {
    console.warn('[agent-session-journal] kept an oversized tool output as-is', error)
    return skipped(rowid)
  }
}

/** Commits a bounded reader-prepared update guarded by logical identity, revision, and full record size. */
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
    const live = db
      .prepare(commitSizesSql(db))
      .get(prepared.rowid, prepared.sessionId, prepared.epoch, prepared.itemId, prepared.revision)
    if (
      live &&
      preparedStoredOutputRewriteBytes(journalItemReplaceableSizesFromRow(live), prepared) <=
        STORED_OUTPUT_WRITER_MAX_BYTES
    ) {
      const cols = buildPreparedStoredOutputUpdateColumns(prepared)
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
  }
  const saved = db
    .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
    .get(JOURNAL_STORED_OUTPUT_CURSOR)
  saveStoredOutputCursor(db, Math.max(saved ? Number(saved.value) : 0, prepared.rowid))
  return { kind: 'stored-output-compaction', more: true }
}
