import type Database from '../../sqlite/sync-database'
import { journalChatBusy, readForgottenJournalChats } from './journal-forgotten-chats'

export function readRetainedHistoryPageUsage(db: Database.Database) {
  const pageSize = Number(db.pragma('page_size', { simple: true }))
  const allocatedBytes = Number(db.pragma('page_count', { simple: true })) * pageSize
  const freeBytes = Number(db.pragma('freelist_count', { simple: true })) * pageSize
  return { allocatedBytes, usedBytes: allocatedBytes - freeBytes }
}

export function readRetainedHistoryUsage(db: Database.Database, limitBytes: number) {
  const { allocatedBytes, usedBytes } = readRetainedHistoryPageUsage(db)
  // Every fresh journal epoch queues an epoch check. Only forgotten chats are known to free space.
  const reclaimPending = readForgottenJournalChats(db, null).length > 0
  const chats =
    usedBytes > limitBytes && !reclaimPending
      ? db
          .prepare(
            'SELECT session_id, last_activity_at FROM journal_chat_state WHERE epoch IS NOT NULL'
          )
          .all()
          .map((row) => ({
            sessionId: String(row.session_id),
            lastActivityAt: Number(row.last_activity_at)
          }))
      : []
  return { allocatedBytes, usedBytes, reclaimPending, chats }
}

/** A batch stops when it accounts for the excess; the writer reclaims the pages asynchronously. */
export function estimateRetainedHistoryBytes(
  db: Database.Database,
  sessionId: string,
  idleBefore: number
): number {
  if (journalChatBusy(db, sessionId, idleBefore)) {
    return 0
  }
  const row = db
    .prepare(`SELECT
    (SELECT coalesce(sum(length(CAST(payload_json AS BLOB))
      + coalesce(length(CAST(wire_json AS BLOB)), 0) + coalesce(length(wire_blob), 0)
      + coalesce(length(output_blob), 0)), 0) FROM journal_items WHERE session_id = ?1)
    + (SELECT coalesce(sum(length(CAST(changes_json AS BLOB))), 0)
      FROM journal_events WHERE session_id = ?1) AS bytes`)
    .get(sessionId)
  return Number(row?.bytes ?? 0)
}
