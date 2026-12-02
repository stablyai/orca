import type Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  journalItemReplaceableSizesFromRow,
  journalItemReplaceableSizesSql,
  journalItemRetainedBytes,
  type JournalItemReplaceableBytes
} from './journal-item-record-bytes'
import { capJournalToolOutput } from './journal-tool-output-cap'
import {
  hasJournalStoredOutput,
  hydrateJournalItemOutputBounded,
  journalStoredOutputMarker,
  journalStoredOutputWrites
} from './journal-stored-output'
import {
  cachedStoredOutputStmt,
  hasStoredOutputWireCache,
  isStoredOutputEligibleHeader,
  JOURNAL_STORED_OUTPUT_CURSOR,
  saveStoredOutputCursor,
  STORED_OUTPUT_WRITER_MAX_BYTES,
  storedOutputMayExceedCap,
  storeVerifiedOutput,
  stripVerifiedStoredOutputPreview,
  writeCappedStoredOutputRow,
  type StoredOutputStatementCache
} from './journal-stored-output-rewrite'

export { JOURNAL_STORED_OUTPUT_CURSOR }

// Each slice is one writer transaction bounded by wall time, full SQLite record rewrite bytes,
// and in-memory decode/serialize bytes so no slice stalls foreground chat reads or writes.
const SCAN_ROWS = 512
const INSPECT_ROWS = 128
const PAGE_REWRITE_BYTES = 128 * 1024
const PAGE_WORK_BYTES = 256 * 1024
const PAGE_MS = 5
const MIN_ROW_BYTES = 512
const SQLITE_PAGE_BYTES = 4096

const SELECT_INLINE_SQL = 'SELECT payload_json, wire_bytes FROM journal_items WHERE rowid=?'
const SELECT_STORED_PAYLOAD_SQL = 'SELECT payload_json FROM journal_items WHERE rowid=?'
const SELECT_BLOB_SQL = 'SELECT output_blob FROM journal_items WHERE rowid=?'
const UPDATE_PAYLOAD_SQL = 'UPDATE journal_items SET payload_json=? WHERE rowid=?'
const UPDATE_STORED_WIRE_SQL =
  'UPDATE journal_items SET payload_json=?, wire_bytes=?, output_blob=? WHERE rowid=?'
const UPDATE_STORED_NO_WIRE_SQL =
  'UPDATE journal_items SET payload_json=?, output_blob=? WHERE rowid=?'

export type JournalStoredOutputCompaction = {
  kind: 'stored-output-compaction'
  more: boolean
  /** Row exceeding the writer slice byte bound; prepared on a reader before a bounded commit. */
  oversizedRowId?: number
}

type SliceBudget = { work: number; rewrite: number; inspected: number; rows: number }
type StoredRowOutcome =
  | { status: 'changed' | 'unchanged'; workBytes: number; rewriteBytes: number }
  | { status: 'oversized' }
  | { status: 'defer' }

const headerSqlByDb = new WeakMap<Database.Database, string>()

function compactionHeaderSql(db: Database.Database): string {
  const cached = headerSqlByDb.get(db)
  if (cached !== undefined) {
    return cached
  }
  const sql = `SELECT rowid, kind, lifecycle_state, wire_version,
      octet_length(output_blob) IS NULL AS inline, ${journalItemReplaceableSizesSql(db)}
    FROM journal_items WHERE rowid>? ORDER BY rowid LIMIT ?`
  headerSqlByDb.set(db, sql)
  return sql
}

function compactInlineRow(
  db: Database.Database,
  cache: StoredOutputStatementCache,
  rowid: number,
  wireVersion: number | null,
  sizes: JournalItemReplaceableBytes
): boolean {
  const row = cachedStoredOutputStmt(db, cache, SELECT_INLINE_SQL).get(rowid)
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
    return writeCappedStoredOutputRow(db, cache, rowid, wireVersion, capped, sizes)
  }
  const stored = storeVerifiedOutput(item)
  if (!stored) {
    return false
  }
  const retained = journalItemRetainedBytes(sizes, {
    wireColumns: false,
    outputBlob: true,
    detail: false
  })
  if (
    retained + Buffer.byteLength(stored.payload, 'utf8') + stored.blob.byteLength >
    STORED_OUTPUT_WRITER_MAX_BYTES
  ) {
    return false
  }
  if (hasStoredOutputWireCache(wireVersion)) {
    const wireBytes =
      row.wire_bytes === null ? Buffer.byteLength(rawPayload, 'utf8') : Number(row.wire_bytes)
    cachedStoredOutputStmt(db, cache, UPDATE_STORED_WIRE_SQL).run(
      stored.payload,
      wireBytes,
      stored.blob,
      rowid
    )
    return true
  }
  cachedStoredOutputStmt(db, cache, UPDATE_STORED_NO_WIRE_SQL).run(
    stored.payload,
    stored.blob,
    rowid
  )
  return true
}

function compactStoredRow(
  db: Database.Database,
  cache: StoredOutputStatementCache,
  rowid: number,
  wireVersion: number | null,
  sizes: JournalItemReplaceableBytes,
  budget: SliceBudget
): StoredRowOutcome {
  const row = cachedStoredOutputStmt(db, cache, SELECT_STORED_PAYLOAD_SQL).get(rowid)
  if (!row) {
    return { status: 'unchanged', workBytes: sizes.payloadBytes, rewriteBytes: 0 }
  }
  const item: AgentJournalRenderItem = JSON.parse(String(row.payload_json))
  const info = journalStoredOutputMarker(item)
  const mayExceedCap = info ? storedOutputMayExceedCap(item) : false
  if (!info || (!mayExceedCap && info.payload.head === '')) {
    return { status: 'unchanged', workBytes: sizes.payloadBytes, rewriteBytes: 0 }
  }
  const expandedJsonBytes = info.marker.jsonBytes ?? info.payload.byteLength * 6 + 2
  const workBytes = sizes.payloadBytes + sizes.blobBytes + expandedJsonBytes
  const rewriteBytes = Math.max(SQLITE_PAGE_BYTES, sizes.recordBytes)
  if (
    workBytes > STORED_OUTPUT_WRITER_MAX_BYTES ||
    sizes.recordBytes > STORED_OUTPUT_WRITER_MAX_BYTES
  ) {
    return { status: 'oversized' }
  }
  if (
    (budget.inspected > 0 && budget.work + workBytes > PAGE_WORK_BYTES) ||
    (budget.rows > 0 && budget.rewrite + rewriteBytes > PAGE_REWRITE_BYTES)
  ) {
    return { status: 'defer' }
  }
  const blobRow = cachedStoredOutputStmt(db, cache, SELECT_BLOB_SQL).get(rowid)
  const blob = blobRow?.output_blob instanceof Uint8Array ? blobRow.output_blob : null
  const hydrated = hydrateJournalItemOutputBounded(item, blob, STORED_OUTPUT_WRITER_MAX_BYTES)
  if (hydrated.status === 'exceeds-bound') {
    return { status: 'oversized' }
  }
  if (hydrated.status === 'unreadable') {
    return { status: 'unchanged', workBytes, rewriteBytes: 0 }
  }
  const capped = mayExceedCap ? capJournalToolOutput(hydrated.item, undefined) : hydrated.item
  if (capped === hydrated.item) {
    const stripped = stripVerifiedStoredOutputPreview(item, hydrated.item)
    if (stripped === item) {
      return { status: 'unchanged', workBytes, rewriteBytes: 0 }
    }
    const strippedJson = JSON.stringify(stripped)
    const retained = journalItemRetainedBytes(sizes, {
      wireColumns: false,
      outputBlob: false,
      detail: false
    })
    if (retained + Buffer.byteLength(strippedJson, 'utf8') > STORED_OUTPUT_WRITER_MAX_BYTES) {
      return { status: 'unchanged', workBytes, rewriteBytes: 0 }
    }
    cachedStoredOutputStmt(db, cache, UPDATE_PAYLOAD_SQL).run(strippedJson, rowid)
    return { status: 'changed', workBytes, rewriteBytes }
  }
  const changed = writeCappedStoredOutputRow(db, cache, rowid, wireVersion, capped, sizes)
  return {
    status: changed ? 'changed' : 'unchanged',
    workBytes,
    rewriteBytes: changed ? rewriteBytes : 0
  }
}

/**
 * Compacts inline tool outputs and diffs into compressed row blobs, strips duplicate inline
 * previews from verified stored-output rows, and retroactively enforces the 64 KiB tool-output cap.
 * Slices yield by wall time or byte budget; rows exceeding `STORED_OUTPUT_WRITER_MAX_BYTES`
 * (including full SQLite record bytes or expanded blob JSON) hand off to a reader.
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
  const initialCursor = saved ? Number(saved.value) : 0
  let cursor = Number.isFinite(initialCursor) ? initialCursor : 0
  const cache: StoredOutputStatementCache = new Map()
  const headers = db.prepare(compactionHeaderSql(db)).iterate(cursor, SCAN_ROWS)
  const budget: SliceBudget = { work: 0, rewrite: 0, inspected: 0, rows: 0 }
  let scanned = 0
  let more = false
  let oversizedRowId: number | undefined
  for (const header of headers) {
    if (
      budget.inspected >= INSPECT_ROWS ||
      budget.rewrite >= PAGE_REWRITE_BYTES ||
      budget.work >= PAGE_WORK_BYTES ||
      (scanned > 0 && performance.now() - started >= PAGE_MS)
    ) {
      more = true
      break
    }
    const rowid = Number(header.rowid)
    const inline = Boolean(header.inline)
    const wireVersion = header.wire_version === null ? null : Number(header.wire_version)
    const sizes = journalItemReplaceableSizesFromRow(header)
    if (
      !isStoredOutputEligibleHeader(
        header.kind,
        wireVersion,
        inline,
        header.lifecycle_state,
        sizes.payloadBytes,
        MIN_ROW_BYTES
      )
    ) {
      scanned++
      cursor = rowid
      continue
    }
    if (
      sizes.payloadBytes > STORED_OUTPUT_WRITER_MAX_BYTES ||
      (inline && sizes.recordBytes > STORED_OUTPUT_WRITER_MAX_BYTES)
    ) {
      more = true
      oversizedRowId = rowid
      break
    }
    if (inline) {
      const rowRewrite = Math.max(SQLITE_PAGE_BYTES, sizes.recordBytes)
      if (
        (budget.inspected > 0 && budget.work + sizes.payloadBytes > PAGE_WORK_BYTES) ||
        (budget.rows > 0 && budget.rewrite + rowRewrite > PAGE_REWRITE_BYTES)
      ) {
        more = true
        break
      }
      scanned++
      cursor = rowid
      budget.inspected++
      budget.work += sizes.payloadBytes
      try {
        if (compactInlineRow(db, cache, rowid, wireVersion, sizes)) {
          budget.rows++
          budget.rewrite += rowRewrite
        }
      } catch (error) {
        console.warn('[agent-session-journal] kept a saved tool output as-is', error)
      }
      continue
    }
    if (budget.inspected > 0 && budget.work + sizes.payloadBytes > PAGE_WORK_BYTES) {
      more = true
      break
    }
    let outcome: StoredRowOutcome
    try {
      outcome = compactStoredRow(db, cache, rowid, wireVersion, sizes, budget)
    } catch (error) {
      console.warn('[agent-session-journal] kept a saved tool output as-is', error)
      outcome = { status: 'unchanged', workBytes: sizes.payloadBytes, rewriteBytes: 0 }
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
    budget.inspected++
    budget.work += outcome.workBytes
    budget.rewrite += outcome.rewriteBytes
    if (outcome.status === 'changed') {
      budget.rows++
    }
  }
  more ||= scanned === SCAN_ROWS
  if (!saved || cursor !== initialCursor) {
    saveStoredOutputCursor(db, cursor)
  }
  return oversizedRowId !== undefined
    ? { kind: 'stored-output-compaction', more, oversizedRowId }
    : { kind: 'stored-output-compaction', more }
}
