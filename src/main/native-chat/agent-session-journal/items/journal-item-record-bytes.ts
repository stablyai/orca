import type Database from '../../../sqlite/sync-database'

/** Hard per-row SQLite record rewrite ceiling so one UPDATE never stalls the sole journal writer. */
export const JOURNAL_MAINTENANCE_MAX_RECORD_BYTES = 512 * 1024

const recordBytesExprByDb = new WeakMap<Database.Database, string>()

/**
 * Header-only SQL expression summing `octet_length(col)` across every column in `journal_items`
 * plus a strict upper bound for SQLite varint/cell headers (`32 + 9 * cols`). Reading
 * `octet_length` inspects only the record header serial types, keeping overflow pages cold.
 */
export function journalItemRecordBytesExpr(db: Database.Database): string {
  const cached = recordBytesExprByDb.get(db)
  if (cached !== undefined) {
    return cached
  }
  const columns = db
    .prepare(`SELECT name FROM pragma_table_info('journal_items')`)
    .all()
    .map((row) => String(row.name))
  const headerOverhead = 32 + 9 * columns.length
  const sumColumns = columns
    .map((name) => `COALESCE(octet_length("${name.replaceAll('"', '""')}"), 0)`)
    .join(' + ')
  const expr = sumColumns.length > 0 ? `${headerOverhead} + ${sumColumns}` : String(headerOverhead)
  recordBytesExprByDb.set(db, expr)
  return expr
}

export type JournalItemReplaceableBytes = {
  recordBytes: number
  payloadBytes: number
  blobBytes: number
  wireJsonBytes: number
  wireBlobBytes: number
  detailBytes: number
}

/** Header-only SELECT projection for `journalItemReplaceableSizesFromRow`. */
export function journalItemReplaceableSizesSql(db: Database.Database): string {
  return `octet_length(payload_json) AS bytes,
      COALESCE(octet_length(output_blob), 0) AS blob_bytes,
      COALESCE(octet_length(wire_json), 0) AS wire_json_bytes,
      COALESCE(octet_length(wire_blob), 0) AS wire_blob_bytes,
      COALESCE(octet_length(detail_json), 0) AS detail_bytes,
      (${journalItemRecordBytesExpr(db)}) AS record_bytes`
}

export function journalItemReplaceableSizesFromRow(
  row: Record<string, unknown>
): JournalItemReplaceableBytes {
  return {
    recordBytes: Number(row.record_bytes),
    payloadBytes: Number(row.bytes),
    blobBytes: Number(row.blob_bytes),
    wireJsonBytes: Number(row.wire_json_bytes),
    wireBlobBytes: Number(row.wire_blob_bytes),
    detailBytes: Number(row.detail_bytes)
  }
}

/**
 * Existing SQLite record bytes that remain unchanged after an UPDATE replacing `payload_json`
 * and an optional subset of output/wire/detail columns.
 */
export function journalItemRetainedBytes(
  sizes: JournalItemReplaceableBytes,
  replaced: { wireColumns: boolean; outputBlob: boolean; detail: boolean }
): number {
  let replacedBytes = sizes.payloadBytes
  if (replaced.outputBlob) {
    replacedBytes += sizes.blobBytes
  }
  if (replaced.detail) {
    replacedBytes += sizes.detailBytes
  }
  if (replaced.wireColumns) {
    replacedBytes += sizes.wireJsonBytes + sizes.wireBlobBytes
  }
  return Math.max(0, sizes.recordBytes - replacedBytes)
}
