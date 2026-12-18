// Indexed side table of unread worker-report provenance so cleanup never scans read or status history.
import type Database from '../../../../sqlite/sync-database'

const REPORT_TYPES =
  "('worker_done', 'escalation', 'merge_ready', 'handoff', 'decision_gate', 'question')"

const TRIGGERS_SQL = `
  CREATE INDEX IF NOT EXISTS idx_unread_worker_report_dispatches_msg
    ON unread_worker_report_dispatches(message_id);

  CREATE TRIGGER IF NOT EXISTS trg_unread_report_dispatches_prov_ins
  AFTER INSERT ON message_dispatch_provenance
  WHEN EXISTS (
    SELECT 1 FROM messages
     WHERE id = NEW.message_id
       AND read = 0
       AND delivery_contract <> 'audit_only'
       AND type IN ${REPORT_TYPES}
  )
  BEGIN
    INSERT OR IGNORE INTO unread_worker_report_dispatches(dispatch_id, message_id)
    VALUES (NEW.dispatch_id, NEW.message_id);
  END;

  CREATE TRIGGER IF NOT EXISTS trg_unread_report_dispatches_prov_del
  AFTER DELETE ON message_dispatch_provenance
  BEGIN
    DELETE FROM unread_worker_report_dispatches
     WHERE dispatch_id = OLD.dispatch_id AND message_id = OLD.message_id;
  END;

  CREATE TRIGGER IF NOT EXISTS trg_unread_report_dispatches_msg_ins
  AFTER INSERT ON messages
  WHEN NEW.read = 0
    AND NEW.delivery_contract <> 'audit_only'
    AND NEW.type IN ${REPORT_TYPES}
  BEGIN
    INSERT OR IGNORE INTO unread_worker_report_dispatches(dispatch_id, message_id)
    SELECT dispatch_id, NEW.id FROM message_dispatch_provenance WHERE message_id = NEW.id;
  END;

  CREATE TRIGGER IF NOT EXISTS trg_unread_report_dispatches_msg_upd_del
  AFTER UPDATE OF read, type, delivery_contract ON messages
  WHEN OLD.read = 0
    AND OLD.delivery_contract <> 'audit_only'
    AND OLD.type IN ${REPORT_TYPES}
    AND NOT (NEW.read = 0 AND NEW.delivery_contract <> 'audit_only' AND NEW.type IN ${REPORT_TYPES})
  BEGIN
    DELETE FROM unread_worker_report_dispatches WHERE message_id = OLD.id;
  END;

  CREATE TRIGGER IF NOT EXISTS trg_unread_report_dispatches_msg_upd_ins
  AFTER UPDATE OF read, type, delivery_contract ON messages
  WHEN NOT (OLD.read = 0 AND OLD.delivery_contract <> 'audit_only' AND OLD.type IN ${REPORT_TYPES})
    AND NEW.read = 0
    AND NEW.delivery_contract <> 'audit_only'
    AND NEW.type IN ${REPORT_TYPES}
  BEGIN
    INSERT OR IGNORE INTO unread_worker_report_dispatches(dispatch_id, message_id)
    SELECT dispatch_id, NEW.id FROM message_dispatch_provenance WHERE message_id = NEW.id;
  END;

  CREATE TRIGGER IF NOT EXISTS trg_unread_report_dispatches_msg_del
  AFTER DELETE ON messages
  WHEN OLD.read = 0
    AND OLD.delivery_contract <> 'audit_only'
    AND OLD.type IN ${REPORT_TYPES}
  BEGIN
    DELETE FROM unread_worker_report_dispatches WHERE message_id = OLD.id;
  END;
`

// Repair peer-Run worker mail already acknowledged before ack paths marked messages read;
// runs after triggers are installed so `unread_worker_report_dispatches` clears in lockstep.
const BACKFILL_ACKED_PEER_RUN_MAIL_SQL = `
  UPDATE messages
     SET read = 1, delivered_at = COALESCE(delivered_at, datetime('now'))
   WHERE id IN (
     SELECT m.id
       FROM peer_runs AS pr
       CROSS JOIN messages AS m INDEXED BY idx_inbox
         ON m.to_handle = 'run:' || pr.run_id AND m.read = 0
       JOIN federation_relay_items AS r
         ON r.dispatch_id = pr.conversation_id
        AND r.direction = 'to_home'
        AND r.message_id = m.id
      WHERE r.kind = 'worker_mail' AND r.acked_at IS NOT NULL
   );
`

/** Installs and backfills `unread_worker_report_dispatches` once using the partial unread-reports index. */
export function installUnreadWorkerReportDispatchesSchema(db: Database.Database): void {
  const exists = Boolean(
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'unread_worker_report_dispatches'"
      )
      .get()
  )
  if (!exists) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS unread_worker_report_dispatches (
          dispatch_id TEXT NOT NULL,
          message_id TEXT NOT NULL,
          PRIMARY KEY (dispatch_id, message_id)
        ) WITHOUT ROWID;
        INSERT OR IGNORE INTO unread_worker_report_dispatches(dispatch_id, message_id)
        SELECT p.dispatch_id, m.id
          FROM messages AS m INDEXED BY idx_messages_unread_worker_reports
          JOIN message_dispatch_provenance AS p ON p.message_id = m.id
         WHERE m.read = 0
           AND m.delivery_contract <> 'audit_only'
           AND m.type IN ${REPORT_TYPES};
        ${TRIGGERS_SQL}
        ${BACKFILL_ACKED_PEER_RUN_MAIL_SQL}
      `)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    return
  }
  db.exec(`${TRIGGERS_SQL}${BACKFILL_ACKED_PEER_RUN_MAIL_SQL}`)
}
