import type Database from '../../sqlite/sync-database'
import { journalChatBusy } from './journal-forgotten-chats'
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
  const sql = `SELECT rowid, session_id, kind, message_role, turn_marker, producer_agent_id,
      octet_length(output_blob) AS output_bytes,
      octet_length(wire_blob) AS wire_blob_bytes,
      octet_length(outline_source_json) AS outline_bytes,
      octet_length(placement_json) AS placement_bytes,
      (${journalItemRecordBytesExpr(db)}) AS record_bytes
    FROM journal_items WHERE rowid>? ORDER BY rowid LIMIT ?`
  headerSqlByDb.set(db, sql)
  return sql
}

// placement_json doubles as the fallback envelope a fork or streamed-message save reads
// (message and turn-marker rows) and carries producer linkage, so those rows keep it.
function keepsPlacement(
  kind: unknown,
  messageRole: unknown,
  turnMarker: unknown,
  producer: unknown
): boolean {
  return (
    turnMarker === 1 ||
    kind === 'message' ||
    messageRole !== null ||
    producer !== null
  )
}

/**
 * Clears the replayable-heavy columns (`output_blob`, `wire_blob`, `outline_source_json` and,
 * where nothing rereads it, `placement_json`) on rows of chats idle since `idleBefore`, in
 * bounded rowid pages. Reads only SQLite record headers for skipped rows so overflow payloads
 * stay cold, reuses the chat-deletion busy check (forks, queued input, recent activity), and
 * keeps `payload_json` — the canonical replay content — untouched. Freed pages return to the
 * OS through the existing incremental page-reclaim pass.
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
  let clearHeavyAndPlacement: ReturnType<Database.Database['prepare']> | undefined

  for (const header of headers) {
    if (scanned > 0 && performance.now() - started >= PAGE_MS) {
      more = true
      break
    }

    scanned++
    cursor = Number(header.rowid)

    const clearOutput = header.output_bytes !== null
    const clearWireBlob = header.wire_blob_bytes !== null
    const clearOutline = header.outline_bytes !== null
    const clearPlacement =
      header.placement_bytes !== null &&
      !keepsPlacement(
        header.kind,
        header.message_role,
        header.turn_marker,
        header.producer_agent_id
      )
    if (!clearOutput && !clearWireBlob && !clearOutline && !clearPlacement) {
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
      continue
    }

    // Skip rows whose complete SQLite record exceeds the rewrite cap while advancing the cursor.
    const rewriteBytes = Number(header.record_bytes)
    if (rewriteBytes > PAGE_REWRITE_BYTES) {
      continue
    }
    if (cleared > 0 && (cleared >= PAGE_ROWS || rewriteBudgetUsed + rewriteBytes > PAGE_REWRITE_BYTES)) {
      more = true
      break
    }

    freedBytes +=
      Number(header.output_bytes ?? 0) +
      Number(header.wire_blob_bytes ?? 0) +
      Number(header.outline_bytes ?? 0) +
      (clearPlacement ? Number(header.placement_bytes ?? 0) : 0)
    rewriteBudgetUsed += rewriteBytes
    cleared++

    if (clearPlacement) {
      clearHeavyAndPlacement ??= db.prepare(
        `UPDATE journal_items
          SET output_blob=NULL, wire_blob=NULL, outline_source_json=NULL, placement_json=NULL
        WHERE rowid=?`
      )
      clearHeavyAndPlacement.run(cursor)
    } else {
      clearHeavy ??= db.prepare(
        `UPDATE journal_items
          SET output_blob=NULL, wire_blob=NULL, outline_source_json=NULL
        WHERE rowid=?`
      )
      clearHeavy.run(cursor)
    }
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
