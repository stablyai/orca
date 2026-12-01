import type Database from '../../sqlite/sync-database'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../agent-session-wire/publication/history/agent-session-item-presentation-contract'
import {
  compressJournalWireJson,
  decompressJournalWireBlob,
  JOURNAL_COMPRESSED_WIRE_VERSION
} from './journal-domain-item-wire'

/** Last rowid examined by the one-time derived-JSON cleanup; never rescans behind it. */
export const JOURNAL_DERIVED_JSON_CLEANUP_CURSOR = 'journal.derived-json-cleanup.cursor'

// Hard bounds on complete rewritten SQLite record bytes (every column + SQLite record/cell header)
// per row and per writer transaction so an oversized record can never stall the sole journal writer.
const SCAN_ROWS = 512
const PAGE_ROWS = 64
const MAX_ROW_REWRITE_BYTES = 512 * 1024
const PAGE_REWRITE_BYTES = 512 * 1024
const PAGE_MS = 5

export type JournalDerivedJsonCleanup = {
  kind: 'derived-json-cleanup'
  more: boolean
}

const headerSqlByDb = new WeakMap<Database.Database, string>()

/**
 * Builds the header-only scan query summing `octet_length(col)` across every column in
 * `journal_items` plus a strict upper bound for SQLite varint/cell headers (`32 + 9 * cols`).
 * Every `octet_length` reads only the record header serial type (no overflow page reads).
 */
function cleanupHeaderSql(db: Database.Database): string {
  const cached = headerSqlByDb.get(db)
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
  const recordBytesExpr =
    sumColumns.length > 0 ? `${headerOverhead} + ${sumColumns}` : String(headerOverhead)
  const sql = `SELECT rowid, root, kind, message_role, wire_version,
      octet_length(outline_source_json) AS outline_bytes,
      octet_length(wire_json) AS wire_json_bytes,
      COALESCE(octet_length(detail_json), 0) AS detail_bytes,
      COALESCE(octet_length(original_stop_note_json), 0) AS stop_bytes,
      (${recordBytesExpr}) AS record_bytes
    FROM journal_items WHERE rowid>? ORDER BY rowid LIMIT ?`
  headerSqlByDb.set(db, sql)
  return sql
}

function keepsOutlineSource(root: unknown, kind: unknown, messageRole: unknown): boolean {
  if (root !== 1) {
    return false
  }
  return (
    kind === 'turn' ||
    kind === 'status' ||
    (kind === 'message' && (messageRole === 'user' || messageRole === 'assistant'))
  )
}

function compressExistingWireRow(
  db: Database.Database,
  rowid: number
): { wireBlob: Buffer; wireBytes: number } | null {
  const row = db.prepare('SELECT wire_json, wire_bytes FROM journal_items WHERE rowid=?').get(rowid)
  if (!row || typeof row.wire_json !== 'string') {
    return null
  }
  const wireBytes =
    typeof row.wire_bytes === 'number' && row.wire_bytes > 0
      ? row.wire_bytes
      : Buffer.byteLength(row.wire_json, 'utf8')
  const wireBlob = compressJournalWireJson(row.wire_json, wireBytes)
  if (!wireBlob || decompressJournalWireBlob(wireBlob, wireBytes) !== row.wire_json) {
    return null
  }
  return { wireBlob, wireBytes }
}

/**
 * Clears redundant `outline_source_json` (non-root, tool-call, diff, reasoning, etc.) and
 * compresses eligible `wire_json` rows into `wire_blob` (`wire_version = -1`, `wire_json = NULL`)
 * in bounded rowid pages. Reads only SQLite record headers for skipped/oversized rows so overflow
 * payloads stay cold.
 */
export function cleanupJournalDerivedJsonPage(db: Database.Database): JournalDerivedJsonCleanup {
  const started = performance.now()
  const saved = db
    .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
    .get(JOURNAL_DERIVED_JSON_CLEANUP_CURSOR)
  const initialCursor = saved ? Number(saved.value) : 0
  let cursor = Number.isFinite(initialCursor) ? initialCursor : 0

  const headers = db.prepare(cleanupHeaderSql(db)).iterate(cursor, SCAN_ROWS)

  let clearOutlineOnly: ReturnType<Database.Database['prepare']> | undefined
  let compressWireOnly: ReturnType<Database.Database['prepare']> | undefined
  let compressWireAndOutline: ReturnType<Database.Database['prepare']> | undefined

  let scanned = 0
  let rows = 0
  let rewriteBudgetUsed = 0
  let more = false

  for (const header of headers) {
    if (scanned > 0 && performance.now() - started >= PAGE_MS) {
      more = true
      break
    }

    const clearOutline =
      header.outline_bytes !== null &&
      !keepsOutlineSource(header.root, header.kind, header.message_role)
    const compressWire =
      header.wire_version === AGENT_SESSION_ITEM_WIRE_VERSION &&
      header.wire_json_bytes !== null &&
      Number(header.detail_bytes) === 0 &&
      Number(header.stop_bytes) === 0 &&
      (header.kind === 'tool-call' || header.kind === 'diff')

    if (!clearOutline && !compressWire) {
      scanned++
      cursor = Number(header.rowid)
      continue
    }

    const rewriteBytes = Number(header.record_bytes)

    // Skip rows whose complete SQLite record exceeds the single-row rewrite cap while advancing cursor.
    if (rewriteBytes > MAX_ROW_REWRITE_BYTES) {
      scanned++
      cursor = Number(header.rowid)
      continue
    }

    if (rows >= PAGE_ROWS || (rows > 0 && rewriteBudgetUsed + rewriteBytes > PAGE_REWRITE_BYTES)) {
      more = true
      break
    }

    scanned++
    cursor = Number(header.rowid)
    rows++
    rewriteBudgetUsed += rewriteBytes

    const compressed = compressWire ? compressExistingWireRow(db, cursor) : null
    if (compressed) {
      if (clearOutline) {
        compressWireAndOutline ??= db.prepare(
          `UPDATE journal_items
            SET outline_source_json=NULL, wire_version=?, wire_bytes=?, wire_json=NULL, wire_blob=?
          WHERE rowid=?`
        )
        compressWireAndOutline.run(
          JOURNAL_COMPRESSED_WIRE_VERSION,
          compressed.wireBytes,
          compressed.wireBlob,
          cursor
        )
      } else {
        compressWireOnly ??= db.prepare(
          `UPDATE journal_items
            SET wire_version=?, wire_bytes=?, wire_json=NULL, wire_blob=?
          WHERE rowid=?`
        )
        compressWireOnly.run(
          JOURNAL_COMPRESSED_WIRE_VERSION,
          compressed.wireBytes,
          compressed.wireBlob,
          cursor
        )
      }
    } else if (clearOutline) {
      clearOutlineOnly ??= db.prepare(
        'UPDATE journal_items SET outline_source_json=NULL WHERE rowid=?'
      )
      clearOutlineOnly.run(cursor)
    }
  }

  more ||= scanned === SCAN_ROWS
  if (cursor !== initialCursor) {
    db.prepare(
      `INSERT INTO agent_session_store_meta(key,value) VALUES(?,?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`
    ).run(JOURNAL_DERIVED_JSON_CLEANUP_CURSOR, String(cursor))
  }
  return { kind: 'derived-json-cleanup', more }
}
