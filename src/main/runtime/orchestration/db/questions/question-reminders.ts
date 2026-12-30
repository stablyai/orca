import { QUESTION_REMINDER_SENDER } from '#shared/orchestration/mailbox/background-wake-sender'
import type { OrchestrationDb } from '../orchestration-db'
import { noteQuestionEdge } from '../messages/question-edges'
import { resetRunMailboxAudienceCache } from '../messages/run-mailbox-audience-cache'
import { currentRunCoordinatorOrcaSessionIdSql } from '../runs/run-coordinator-orca-session'

const MAX_REMINDERS = 3

export function questionReminderIntervalMs(): number {
  const minutes = Number(process.env.ORCA_QUESTION_REMINDER_MINUTES)
  return Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440 ? minutes * 60_000 : 0
}

const COORDINATOR = `('terminal:' || r.coordinator_handle,
  'session:' || ${currentRunCoordinatorOrcaSessionIdSql('r')})`

// The paired worker's home owns its reminder. The server running it never queues one back.
const CURRENT = `EXISTS (
  SELECT 1 FROM runs r JOIN messages m ON m.run_id = r.id
  WHERE r.id = s.run_id AND r.consumer_generation = s.generation
    AND s.taker IN ${COORDINATOR} AND m.id = s.message_id
    AND m.to_handle = 'run:' || r.id AND m.delivery_contract = 'current_delivery'
    AND (EXISTS (
      SELECT 1 FROM question_threads q JOIN dispatch_contexts d ON d.id = q.dispatch_id
      WHERE q.message_id = s.message_id AND q.dispatch_id = s.dispatch_id
        AND q.run_id = r.id AND d.run_id = r.id
        AND q.taken_by = s.taker AND q.awaiting = 1 AND q.told IS NULL AND q.status = 'pending'
        AND d.status IN ('pending', 'dispatched')
    ) OR EXISTS (
      SELECT 1 FROM remote_owned_questions q
      JOIN remote_dispatches d ON d.dispatch_id = q.dispatch_id AND d.conversation_id = q.conversation_id
      JOIN remote_run_links l ON l.conversation_id = q.conversation_id AND l.state = 'open'
      WHERE q.message_id = s.message_id AND q.dispatch_id = s.dispatch_id
        AND q.run_id = r.id AND d.run_id = r.id
        AND l.run_id = r.id AND l.environment_id = q.environment_id AND d.environment_id = q.environment_id
        AND q.taken_by = s.taker AND q.awaiting = 1 AND q.ended IS NULL
        AND d.status IN ('pending', 'dispatched') AND d.task_settled_here = 0
        AND COALESCE(d.worker_state, '') NOT IN ('succeeded', 'failed', 'stopped', 'abandoned')
    ))
)`

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS question_reminders (
    message_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, dispatch_id TEXT NOT NULL,
    generation INTEGER NOT NULL, taker TEXT NOT NULL, due_at INTEGER,
    sent INTEGER NOT NULL DEFAULT 0, notice_id TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_question_reminders_run ON question_reminders(run_id);
  CREATE INDEX IF NOT EXISTS idx_question_reminders_dispatch ON question_reminders(dispatch_id);
`

function questionTriggers(table: string, ended: string): string {
  return `
    CREATE TEMP TRIGGER IF NOT EXISTS reminder_take_${table}
    AFTER UPDATE OF taken_by ON main.${table}
    WHEN OLD.taken_by IS NULL AND NEW.awaiting = 1
    BEGIN
      INSERT OR IGNORE INTO question_reminders(message_id, run_id, dispatch_id, generation, taker)
      SELECT NEW.message_id, r.id, NEW.dispatch_id, r.consumer_generation, NEW.taken_by
      FROM runs r JOIN messages m ON m.run_id = r.id
      WHERE r.id = NEW.run_id AND m.id = NEW.message_id AND m.to_handle = 'run:' || r.id
        AND NEW.taken_by IN ${COORDINATOR} AND NEW.taken_by NOT LIKE 'terminal:peer:%'
        AND m.delivery_contract = 'current_delivery';
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS reminder_settle_${table}
    AFTER UPDATE ON main.${table}
    WHEN OLD.awaiting = 1 AND (NEW.awaiting IS NOT 1 OR NEW.taken_by IS NOT OLD.taken_by OR ${ended})
    BEGIN DELETE FROM question_reminders WHERE message_id = OLD.message_id; END;
    CREATE TEMP TRIGGER IF NOT EXISTS reminder_delete_${table}
    AFTER DELETE ON main.${table}
    BEGIN DELETE FROM question_reminders WHERE message_id = OLD.message_id; END;`
}

const ENABLED_TRIGGERS = `
  ${questionTriggers('question_threads', "NEW.status <> 'pending' OR NEW.told IS NOT NULL")}
  ${questionTriggers('remote_owned_questions', 'NEW.ended IS NOT NULL')}
  -- A terminal pointer takes ownership while the question is still unread.
  CREATE TEMP TRIGGER IF NOT EXISTS reminder_question_read
  AFTER UPDATE OF read ON main.messages
  WHEN OLD.read = 0 AND NEW.read = 1 AND NEW.type = 'question'
  BEGIN
    UPDATE question_reminders SET due_at = orca_reminder_due()
    WHERE message_id = NEW.id AND sent = 0;
  END;
  -- Arm the next deadline in the consuming read, before its mailbox edge can run.
  CREATE TEMP TRIGGER IF NOT EXISTS reminder_read
  AFTER UPDATE OF read ON main.messages
  WHEN OLD.read = 0 AND NEW.read = 1 AND NEW.from_handle = '${QUESTION_REMINDER_SENDER}'
  BEGIN
    UPDATE question_reminders SET due_at = orca_reminder_due()
    WHERE message_id = NEW.thread_id AND notice_id = NEW.id AND sent < ${MAX_REMINDERS};
  END;
  CREATE TEMP TRIGGER IF NOT EXISTS reminder_takeover
  AFTER UPDATE OF consumer_generation ON main.runs WHEN OLD.consumer_generation <> NEW.consumer_generation
  BEGIN DELETE FROM question_reminders WHERE run_id = OLD.id; END;
  CREATE TEMP TRIGGER IF NOT EXISTS reminder_local_settle
  AFTER UPDATE OF status ON main.dispatch_contexts WHEN NEW.status NOT IN ('pending', 'dispatched')
  BEGIN DELETE FROM question_reminders WHERE dispatch_id = NEW.id AND run_id = NEW.run_id; END;
  CREATE TEMP TRIGGER IF NOT EXISTS reminder_remote_settle
  AFTER UPDATE OF status, worker_state, task_settled_here ON main.remote_dispatches
  WHEN NEW.status NOT IN ('pending', 'dispatched') OR NEW.task_settled_here <> 0
    OR NEW.worker_state IN ('succeeded', 'failed', 'stopped', 'abandoned')
  BEGIN DELETE FROM question_reminders WHERE dispatch_id = NEW.dispatch_id AND run_id = NEW.run_id; END;
  CREATE TEMP TRIGGER IF NOT EXISTS reminder_unlink
  AFTER UPDATE OF state ON main.remote_run_links WHEN NEW.state <> 'open'
  BEGIN
    DELETE FROM question_reminders WHERE dispatch_id IN
      (SELECT dispatch_id FROM remote_dispatches WHERE conversation_id = NEW.conversation_id);
  END;
`

const WITHDRAW = `
  CREATE TEMP TRIGGER IF NOT EXISTS reminder_withdraw
  AFTER DELETE ON main.question_reminders WHEN OLD.notice_id IS NOT NULL
  BEGIN
    UPDATE messages SET read = 1, delivered_at = COALESCE(delivered_at, datetime('now')),
      pointer_enter_pending = 0, pointer_pty_id = NULL, pointer_process_incarnation = NULL
    WHERE id = OLD.notice_id AND read = 0;
    SELECT orca_reminder_withdrawn(OLD.run_id);
  END;
`

// Opening without the opt-in also retires unread reminders from a previous session.
export function questionReminderSchema(db: OrchestrationDb): string {
  db.db.function('orca_reminder_withdrawn', (runId: unknown) => {
    if (typeof runId === 'string') {
      const mailbox = `run:${runId}`
      resetRunMailboxAudienceCache(db, mailbox)
      noteQuestionEdge({ kind: 'mailbox', mailbox })
    }
    return null
  })
  const interval = db.questionReminderIntervalMs
  if (!interval) {
    return `${SCHEMA}${WITHDRAW}DELETE FROM question_reminders;`
  }
  db.db.function('orca_reminder_due', () => Date.now() + interval)
  return `${SCHEMA}${WITHDRAW}${ENABLED_TRIGGERS}
    DELETE FROM question_reminders AS s WHERE NOT ${CURRENT};`
}

// The caller inserts the mail in the same transaction. Even a second decision with stale facts
// must claim the same attempt and find its predecessor read.
export const CLAIM_QUESTION_REMINDER = `
  UPDATE question_reminders AS s
  SET sent = sent + 1, notice_id = ?, due_at = NULL
  WHERE message_id = ? AND taker = ? AND generation = ? AND sent + 1 = ? AND due_at <= ?
    AND NOT EXISTS (SELECT 1 FROM messages WHERE id IN (s.message_id, s.notice_id) AND read = 0)
    AND ${CURRENT}`
