import type Database from '../../sqlite/sync-database'
import { journalContextEpoch } from './context-epochs/journal-context-epoch'

export type JournalWorkerTurnRecovery = {
  id: string
  sessionId: string
  epoch: string
  turnId: string
  dispatchId: string
  target: 'local' | 'remote'
  text: string
  detail?: string
}

export type JournalWorkerTurnRecoveryRead = { sessionId: string } | { after: string }

export type JournalWorkerTurnRecoveryWrite =
  | { save: JournalWorkerTurnRecovery }
  | { remove: string }

export const JOURNAL_WORKER_TURN_PAGE_SIZE = 32
const RECOVERY_COLUMNS = 'id, session_id, epoch, turn_id, dispatch_id, target, text, detail'
export const JOURNAL_WORKER_TURN_RECOVERY_PAGE = `SELECT ${RECOVERY_COLUMNS}
  FROM journal_worker_turn_recovery WHERE id > ? ORDER BY id LIMIT ${JOURNAL_WORKER_TURN_PAGE_SIZE}`
export const JOURNAL_WORKER_TURN_RECOVERY_BY_SESSION = `SELECT ${RECOVERY_COLUMNS}
  FROM journal_worker_turn_recovery WHERE session_id = ? ORDER BY id LIMIT ${JOURNAL_WORKER_TURN_PAGE_SIZE}`
export const JOURNAL_WORKER_LATEST_TURN = `SELECT item_id, lifecycle_state, queue_failed_outcome
  FROM journal_items INDEXED BY journal_items_teardown_turn
  WHERE session_id = ? AND epoch = ? AND hidden = 0 AND root = 1
    AND turn_id IS NOT NULL AND queue_command_turn = 0 AND sequence > ?
  ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 1`

const openedRecoveries = new WeakMap<object, readonly JournalWorkerTurnRecovery[]>()

export function retainOpenedWorkerTurnRecoveries<Journal extends object>(
  journal: Journal,
  records: readonly JournalWorkerTurnRecovery[] | undefined
): Journal {
  if (records?.length) {
    openedRecoveries.set(journal, records)
  }
  return journal
}

export function takeOpenedWorkerTurnRecoveries(journal: object) {
  const records = openedRecoveries.get(journal) ?? []
  openedRecoveries.delete(journal)
  return records
}

export function ensureWorkerTurnRecoveryTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS journal_worker_turn_recovery (
      id TEXT PRIMARY KEY NOT NULL,
      session_id TEXT NOT NULL REFERENCES agent_session_records(session_id) ON DELETE CASCADE,
      epoch TEXT NOT NULL,
      turn_id TEXT NOT NULL,
      dispatch_id TEXT NOT NULL,
      target TEXT NOT NULL CHECK(target IN ('local', 'remote')),
      text TEXT NOT NULL,
      detail TEXT
    );
    CREATE INDEX IF NOT EXISTS journal_worker_turn_recovery_session
      ON journal_worker_turn_recovery(session_id, id);
    CREATE TEMP TRIGGER IF NOT EXISTS journal_worker_turn_recovery_new_turn
      AFTER INSERT ON journal_items
      WHEN NEW.hidden = 0 AND NEW.root = 1 AND NEW.turn_marker = 1
      BEGIN DELETE FROM journal_worker_turn_recovery
        WHERE session_id = NEW.session_id AND (turn_id <> NEW.item_id OR NEW.context_clear = 1);
      END;
    CREATE TEMP TRIGGER IF NOT EXISTS journal_worker_turn_recovery_reopened_turn
      AFTER UPDATE OF lifecycle_state, hidden, root ON journal_items
      WHEN NEW.hidden = 0 AND NEW.root = 1 AND NEW.turn_marker = 1
        AND NEW.lifecycle_state = 'running'
        AND (OLD.lifecycle_state IS NOT NEW.lifecycle_state OR OLD.hidden <> 0 OR OLD.root <> 1)
      BEGIN DELETE FROM journal_worker_turn_recovery WHERE session_id = NEW.session_id; END;
  `)
}

function isCurrentFailedTurn(db: Database.Database, record: JournalWorkerTurnRecovery): boolean {
  const head = db
    .prepare('SELECT epoch, context_boundary FROM journal_chat_state WHERE session_id = ?')
    .get(record.sessionId)
  if (
    typeof head?.epoch !== 'string' ||
    journalContextEpoch(head.epoch, Number(head.context_boundary)) !== record.epoch
  ) {
    return false
  }
  const clear = db
    .prepare(`SELECT MAX(sequence) AS sequence
    FROM journal_items INDEXED BY journal_items_context_clear
    WHERE session_id = ? AND epoch = ? AND hidden = 0 AND context_clear = 1`)
    .get(record.sessionId, head.epoch)
  const boundary = Math.max(Number(head.context_boundary), Number(clear?.sequence ?? 0))
  const latest = db.prepare(JOURNAL_WORKER_LATEST_TURN).get(record.sessionId, head.epoch, boundary)
  return (
    latest?.item_id === record.turnId &&
    latest.lifecycle_state !== 'running' &&
    latest.queue_failed_outcome === 1
  )
}

export function writeJournalWorkerTurnRecovery(
  db: Database.Database,
  operation: JournalWorkerTurnRecoveryWrite
): boolean {
  if ('remove' in operation) {
    db.prepare('DELETE FROM journal_worker_turn_recovery WHERE id = ?').run(operation.remove)
    return true
  }
  const { save } = operation
  if (!isCurrentFailedTurn(db, save)) {
    return false
  }
  db.prepare(`
    INSERT INTO journal_worker_turn_recovery (id, session_id, epoch, turn_id, dispatch_id, target, text, detail)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING
  `).run(
    save.id,
    save.sessionId,
    save.epoch,
    save.turnId,
    save.dispatchId,
    save.target,
    save.text,
    save.detail ?? null
  )
  return true
}

export function readJournalWorkerTurnRecoveries(
  db: Database.Database,
  operation: JournalWorkerTurnRecoveryRead
): { records: JournalWorkerTurnRecovery[]; stale: string[] } {
  const session = 'sessionId' in operation
  const rows = db
    .prepare(session ? JOURNAL_WORKER_TURN_RECOVERY_BY_SESSION : JOURNAL_WORKER_TURN_RECOVERY_PAGE)
    .all(session ? operation.sessionId : operation.after)
  const records: JournalWorkerTurnRecovery[] = []
  const stale: string[] = []
  for (const row of rows) {
    const {
      id,
      session_id: sessionId,
      epoch,
      turn_id: turnId,
      dispatch_id: dispatchId,
      target,
      text,
      detail
    } = row
    if (
      typeof id !== 'string' ||
      typeof sessionId !== 'string' ||
      typeof epoch !== 'string' ||
      typeof turnId !== 'string' ||
      typeof dispatchId !== 'string' ||
      typeof text !== 'string' ||
      (target !== 'local' && target !== 'remote')
    ) {
      continue
    }
    const record: JournalWorkerTurnRecovery = {
      id,
      sessionId,
      epoch,
      turnId,
      dispatchId,
      target,
      text,
      ...(typeof detail === 'string' ? { detail } : {})
    }
    if (session && !isCurrentFailedTurn(db, record)) {
      stale.push(id)
    } else {
      records.push(record)
    }
  }
  return { records, stale }
}
