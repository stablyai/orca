import type Database from '../../../sqlite/sync-database'
import type {
  JournalSqlDatabaseRead,
  JournalSqlDatabaseReadResult
} from './journal-sql-database-read-types'

type AttachmentClaimRead = Extract<
  JournalSqlDatabaseRead,
  {
    kind: 'attachment-claims' | 'attachment-sessions' | 'session-attachments' | 'attachment-sweeps'
  }
>

/** Upload claims and sweep marks, read inside the caller's snapshot transaction. */
export function readJournalSqlAttachmentClaims(
  db: Database.Database,
  operation: AttachmentClaimRead
): JournalSqlDatabaseReadResult {
  switch (operation.kind) {
    case 'attachment-claims':
      return {
        kind: 'attachment-claims',
        claims: db
          .prepare(`SELECT rowid, upload_id, session_id FROM agent_session_attachment_claims
            WHERE rowid>? ORDER BY rowid LIMIT 128`)
          .all(operation.after)
          .map((row) => ({
            rowid: Number(row.rowid),
            uploadId: String(row.upload_id),
            sessionId: String(row.session_id)
          }))
      }
    case 'attachment-sessions':
      return {
        kind: 'attachment-sessions',
        sessionIds: db
          .prepare('SELECT session_id FROM agent_session_attachment_claims WHERE upload_id=?')
          .all(operation.uploadId)
          .map((row) => String(row.session_id))
      }
    case 'session-attachments':
      return {
        kind: 'session-attachments',
        uploadIds: db
          .prepare(`SELECT upload_id FROM agent_session_attachment_claims
            WHERE session_id=? ORDER BY claimed_at DESC, rowid DESC`)
          .all(operation.sessionId)
          .map((row) => String(row.upload_id))
      }
    case 'attachment-sweeps': {
      const rows =
        operation.after === null
          ? db
              .prepare(`SELECT upload_id FROM agent_session_attachment_sweeps
                ORDER BY upload_id LIMIT 128`)
              .all()
          : db
              .prepare(`SELECT upload_id FROM agent_session_attachment_sweeps
                WHERE upload_id>? ORDER BY upload_id LIMIT 128`)
              .all(operation.after)
      return { kind: 'attachment-sweeps', uploadIds: rows.map((row) => String(row.upload_id)) }
    }
  }
}
