import type Database from '../../sqlite/sync-database'
import { journalChatBusy } from './journal-forgotten-chats'
import { keepsOutlineSource } from './journal-derived-json-cleanup'
import {
  JOURNAL_MAINTENANCE_MAX_RECORD_BYTES,
  journalItemRecordBytesExpr
} from './journal-item-record-bytes'

/** Last rowid examined by the idle-retention clear; the next pass restarts behind the day's mark. */
export const JOURNAL_RETENTION_CLEAR_CURSOR = 'journal.retention-clear.cursor'
export const JOURNAL_RETENTION_CLEAR_COMPLETED_AT = 'journal.retention-clear.completed-at'

// One full pass per day: chats keep going idle, and a rescan skips cleared rows cheaply.
export const JOURNAL_RETENTION_CLEAR_INTERVAL_MS = 24 * 60 * 60 * 1000

// Page bounds mirror derived-JSON cleanup so a queued writer never waits past a few milliseconds.
const SCAN_ROWS = 512
const PAGE_ROWS = 64
const PAGE_REWRITE_BYTES = JOURNAL_MAINTENANCE_MAX_RECORD_BYTES
const PAGE_MS = 5

export type JournalRetentionClear = {
  kind: 'retention-clear'
  more: boolean
  cleared: number
  freedBytes: number
}

/** Reads settings each periodic tick; null disables the pass entirely. */
export type JournalRetentionIdleBefore = () => number | null

const headerSqlByDb = new WeakMap<Database.Database, string>()

function retentionHeaderSql(db: Database.Database): string {
  const cached = headerSqlByDb.get(db)
  if (cached !== undefined) {
    return cached
  }
  const sql = `SELECT rowid, session_id, root, kind, message_role,
      octet_length(output_blob) AS output_bytes,
      octet_length(wire_blob) AS wire_blob_bytes,
      octet_length(outline_source_json) AS outline_bytes,
      (${journalItemRecordBytesExpr(db)}) AS record_bytes
    FROM journal_items WHERE rowid>? ORDER BY rowid LIMIT ?`
  headerSqlByDb.set(db, sql)
  return sql
}

// A stored-output row keeps its text ONLY in output_blob (payload head is ''), so the blob is
// never cleared; the reader has no rebuild path. Detected per candidate row, not per scan.
const storedMarkerSql = `SELECT
    json_type(payload_json,'$.body.output.stored') AS outputStored,
    json_type(payload_json,'$.body.patch.stored') AS patchStored
  FROM journal_items WHERE rowid=?`

function outputBlobIsOnlyCopy(db: Database.Database, rowid: number): boolean {
  const row = db.prepare(storedMarkerSql).get(rowid) as
    | { outputStored: unknown; patchStored: unknown }
    | undefined
  return row !== undefined && (row.outputStored !== null || row.patchStored !== null)
}

/**
 * Clears the replayable-heavy columns (`output_blob` where the payload still holds the text,
 * `wire_blob`, and `outline_source_json` on rows no outline reader selects) on rows of chats
 * idle since `idleBefore`, in bounded rowid pages. `payload_json` — the canonical replay
 * content — and `placement_json` — the oversized-history fallback envelope — stay untouched.
 * Reads only SQLite record headers for skipped rows so overflow payloads stay cold, reuses
 * the chat-deletion busy check (forks, queued input, recent activity). Freed pages return to
 * the OS through the existing incremental page-reclaim pass.
 */
export function clearJournalRetentionFieldsPage(
  db: Database.Database,
  operation: { now: number; idleBefore: number }
): JournalRetentionClear {
  const { now, idleBefore } = operation
  const completed = db
    .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
    .get(JOURNAL_RETENTION_CLEAR_COMPLETED_AT)
  const completedAt = completed ? Number(completed.value) : null
  if (completedAt !== null && Number.isFinite(completedAt) && now - completedAt < JOURNAL_RETENTION_CLEAR_INTERVAL_MS) {
    return { kind: 'retention-clear', more: false, cleared: 0, freedBytes: 0 }
  }

  const saved = db
    .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
    .get(JOURNAL_RETENTION_CLEAR_CURSOR)
  const initialCursor = saved ? Number(saved.value) : 0
  let cursor = Number.isFinite(initialCursor) ? initialCursor : 0

  const started = performance.now()
  const headers = db.prepare(retentionHeaderSql(db)).iterate(cursor, SCAN_ROWS)
  const busyBySession = new Map<string, boolean>()
  let scanned = 0
  let cleared = 0
  let freedBytes = 0
  let rewriteBudgetUsed = 0
  let more = false

  let clearHeavy: ReturnType<Database.Database['prepare']> | undefined
  let clearHeavyOutline: ReturnType<Database.Database['prepare']> | undefined
  let clearWireOnly: ReturnType<Database.Database['prepare']> | undefined
  let clearWireOutline: ReturnType<Database.Database['prepare']> | undefined

  for (const header of headers) {
    if (scanned > 0 && performance.now() - started >= PAGE_MS) {
      more = true
      break
    }

    const hasOutput = header.output_bytes !== null
    const clearOutline =
      header.outline_bytes !== null &&
      !keepsOutlineSource(header.root, header.kind, header.message_role)
    const clearWireBlob = header.wire_blob_bytes !== null
    if (!hasOutput && !clearOutline && !clearWireBlob) {
      scanned++
      cursor = Number(header.rowid)
      continue
    }

    // A chat the journal still shows in use (fork held, input queued, activity since idleBefore)
    // keeps every fat column until it goes quiet again.
    const sessionId = String(header.session_id)
    let busy = busyBySession.get(sessionId)
    if (busy === undefined) {
      busy = journalChatBusy(db, sessionId, idleBefore)
      busyBySession.set(sessionId, busy)
    }
    if (busy) {
      scanned++
      cursor = Number(header.rowid)
      continue
    }

    // Skip rows whose complete SQLite record exceeds the single-row rewrite cap while advancing cursor.
    const rewriteBytes = Number(header.record_bytes)
    if (rewriteBytes > PAGE_REWRITE_BYTES) {
      scanned++
      cursor = Number(header.rowid)
      continue
    }

    if (cleared >= PAGE_ROWS || (cleared > 0 && rewriteBudgetUsed + rewriteBytes > PAGE_REWRITE_BYTES)) {
      more = true
      break
    }

    scanned++
    cursor = Number(header.rowid)

    if (hasOutput && outputBlobIsOnlyCopy(db, cursor)) {
      // The blob is the text's only copy: clear wire/outline, keep output_blob.
      if (clearWireBlob || clearOutline) {
        if (clearOutline) {
          clearWireOutline ??= db.prepare(
            'UPDATE journal_items SET wire_blob=NULL, outline_source_json=NULL WHERE rowid=?'
          )
          clearWireOutline.run(cursor)
        } else {
          clearWireOnly ??= db.prepare('UPDATE journal_items SET wire_blob=NULL WHERE rowid=?')
          clearWireOnly.run(cursor)
        }
        freedBytes += Number(header.wire_blob_bytes ?? 0) + (clearOutline ? Number(header.outline_bytes ?? 0) : 0)
        cleared++
      }
      // Output-only row whose blob is the only copy: nothing clearable, deliberate skip.
      rewriteBudgetUsed += rewriteBytes
      continue
    }

    if (clearOutline) {
      clearHeavyOutline ??= db.prepare(
        'UPDATE journal_items SET output_blob=NULL, wire_blob=NULL, outline_source_json=NULL WHERE rowid=?'
      )
      clearHeavyOutline.run(cursor)
    } else {
      clearHeavy ??= db.prepare(
        'UPDATE journal_items SET output_blob=NULL, wire_blob=NULL WHERE rowid=?'
      )
      clearHeavy.run(cursor)
    }
    freedBytes +=
      Number(header.output_bytes ?? 0) +
      Number(header.wire_blob_bytes ?? 0) +
      (clearOutline ? Number(header.outline_bytes ?? 0) : 0)
    rewriteBudgetUsed += rewriteBytes
    cleared++
  }

  more ||= scanned === SCAN_ROWS
  if (cursor !== initialCursor || !more) {
    // A completed pass restarts behind rowid 0 so tomorrow's rescan sees newly idle chats.
    db.prepare(
      `INSERT INTO agent_session_store_meta(key,value) VALUES(?,?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`
    ).run(JOURNAL_RETENTION_CLEAR_CURSOR, String(more ? cursor : 0))
  }
  if (!more) {
    db.prepare('INSERT OR REPLACE INTO agent_session_store_meta(key,value) VALUES(?,?)')
      .run(JOURNAL_RETENTION_CLEAR_COMPLETED_AT, String(now))
  }
  return { kind: 'retention-clear', more, cleared, freedBytes }
}
