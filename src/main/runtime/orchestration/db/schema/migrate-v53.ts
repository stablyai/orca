import type { OrchestrationDb } from '../orchestration-db'

/** The local chat session and message sequence waiting on an open outgoing bot request,
 *  cleared once it settles. Backfills recent active local requests once on v52 -> v53 upgrade. */
export function migrateV53(this: OrchestrationDb, current: number): void {
  if (current >= 53) {
    return
  }
  if (!this.hasColumn('bot_requests', 'open_from_session')) {
    this.db.exec('ALTER TABLE bot_requests ADD COLUMN open_from_session TEXT')
  }
  if (!this.hasColumn('bot_requests', 'open_sequence')) {
    this.db.exec('ALTER TABLE bot_requests ADD COLUMN open_sequence INTEGER')
  }
  this.db.exec(`
    UPDATE bot_requests
       SET open_from_session = (
             SELECT substr(m.from_handle, 17) FROM messages m WHERE m.id = bot_requests.message_id
           ),
           open_sequence = (
             SELECT m.sequence FROM messages m WHERE m.id = bot_requests.message_id
           )
     WHERE open_from_session IS NULL
       AND purpose IN ('handoff', 'question')
       AND NOT EXISTS (
         SELECT 1 FROM bot_request_outcomes o WHERE o.message_id = bot_requests.message_id
       )
       AND EXISTS (
         SELECT 1 FROM messages m
          WHERE m.id = bot_requests.message_id
            AND substr(m.from_handle, 1, 16) = 'orca_session_id:'
            AND m.created_at >= datetime('now', '-24 hours')
       )
       AND json_valid(record)
       AND json_extract(record, '$.fromWorker') IS NULL
       AND json_extract(record, '$.fromPairedComputer') IS NULL
       AND json_extract(record, '$.fromPairedServer') IS NULL;
    DROP INDEX IF EXISTS idx_bot_requests_open_from_session;
    CREATE INDEX IF NOT EXISTS idx_bot_requests_open_from_session
      ON bot_requests(open_from_session, open_sequence DESC)
      WHERE open_from_session IS NOT NULL;
  `)
}
