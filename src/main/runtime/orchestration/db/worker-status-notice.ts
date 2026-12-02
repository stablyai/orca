import type Database from '../../../sqlite/sync-database'
import { sharedTaskResultSql } from './dispatch-context/dispatch-worker-result'

const NOTICE_FUNCTION = 'orca_worker_status_changed'
const SHARED_RESULT_CHANGED = `(${sharedTaskResultSql('OLD.result')}) IS NOT (${sharedTaskResultSql('NEW.result')})`
const TASK_DISPLAY_CHANGED = `OLD.spec IS NOT NEW.spec OR OLD.task_title IS NOT NEW.task_title
  OR OLD.display_name IS NOT NEW.display_name OR (${SHARED_RESULT_CHANGED})`

/** What a write did to a Dispatch's rows: a new Dispatch, a change to one, a progress-only note, or a removal. */
export type DispatchRowChange = 'inserted' | 'written' | 'progress' | 'deleted'

/**
 * Calls `notice` with the Dispatch's id on every write to it, its worker, its terminal resource or its
 * Task, and on their removal (a reset deletes them all), whichever writer made it, so a reader of
 * worker rows hears of a settlement no agent phase change announced. The reader decides whether what it
 * shows changed. Any UPDATE fires, not a column list: TEMP triggers that named columns would stop a
 * migration on this connection from dropping one. TEMP triggers live on this connection only and leave
 * the file's schema alone. A rolled-back change still calls it.
 */
export function installWorkerStatusNotice(
  db: Database.Database,
  notice: (dispatchId: string | null, change: DispatchRowChange) => void
): void {
  db.function(NOTICE_FUNCTION, (dispatchId: unknown, change: unknown) => {
    try {
      notice(
        typeof dispatchId === 'string' ? dispatchId : null,
        change === 'inserted' || change === 'deleted' ? change : 'written'
      )
    } catch (error) {
      // A throw here would fail the write that fired it.
      console.warn('[orchestration] worker status notice failed', error)
    }
    return null
  })
  db.exec(`
    CREATE TEMP TRIGGER IF NOT EXISTS orca_dispatch_insert_notice
    AFTER INSERT ON main.dispatch_contexts
    BEGIN SELECT ${NOTICE_FUNCTION}(NEW.id, 'inserted'); END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_dispatch_update_notice
    AFTER UPDATE ON main.dispatch_contexts
    BEGIN SELECT ${NOTICE_FUNCTION}(NEW.id, 'written'); END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_dispatch_delete_notice
    AFTER DELETE ON main.dispatch_contexts
    BEGIN SELECT ${NOTICE_FUNCTION}(OLD.id, 'deleted'); END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_worker_insert_notice
    AFTER INSERT ON main.worker_dispatches
    BEGIN SELECT ${NOTICE_FUNCTION}(NEW.dispatch_id, 'written'); END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_worker_update_notice
    AFTER UPDATE ON main.worker_dispatches
    BEGIN SELECT ${NOTICE_FUNCTION}(NEW.dispatch_id, 'written'); END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_worker_delete_notice
    AFTER DELETE ON main.worker_dispatches
    BEGIN SELECT ${NOTICE_FUNCTION}(OLD.dispatch_id, 'deleted'); END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_worker_resource_insert_notice
    AFTER INSERT ON main.worker_terminal_resources
    BEGIN SELECT ${NOTICE_FUNCTION}(NEW.owner_dispatch_id, 'written'); END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_worker_resource_update_notice
    AFTER UPDATE ON main.worker_terminal_resources
    BEGIN
      SELECT ${NOTICE_FUNCTION}(OLD.owner_dispatch_id, 'written')
        WHERE OLD.owner_dispatch_id IS NOT NEW.owner_dispatch_id;
      SELECT ${NOTICE_FUNCTION}(NEW.owner_dispatch_id, 'written');
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_worker_resource_delete_notice
    AFTER DELETE ON main.worker_terminal_resources
    BEGIN SELECT ${NOTICE_FUNCTION}(OLD.owner_dispatch_id, 'deleted'); END;
    -- A paired server's own Dispatch: its insert is 'written', as it creates no Dispatch here.
    CREATE TEMP TRIGGER IF NOT EXISTS orca_remote_dispatch_insert_notice
    AFTER INSERT ON main.remote_dispatches
    BEGIN SELECT ${NOTICE_FUNCTION}(NEW.dispatch_id, 'written'); END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_remote_dispatch_update_notice
    AFTER UPDATE ON main.remote_dispatches
    BEGIN SELECT ${NOTICE_FUNCTION}(NEW.dispatch_id, 'written'); END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_remote_dispatch_delete_notice
    AFTER DELETE ON main.remote_dispatches
    BEGIN SELECT ${NOTICE_FUNCTION}(OLD.dispatch_id, 'deleted'); END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_task_display_update_notice
    AFTER UPDATE ON main.tasks
    WHEN ${TASK_DISPLAY_CHANGED}
    BEGIN
      SELECT ${NOTICE_FUNCTION}(d.id, 'written') FROM main.dispatch_contexts d WHERE d.task_id = NEW.id;
      SELECT ${NOTICE_FUNCTION}(rd.dispatch_id, 'written') FROM main.remote_dispatches rd
      WHERE rd.task_id = NEW.id;
    END;
    -- A settled Dispatch owns its lifecycle. The Dispatch write that settles an attempt already notifies it.
    CREATE TEMP TRIGGER IF NOT EXISTS orca_task_lifecycle_update_notice
    AFTER UPDATE ON main.tasks
    WHEN OLD.status IS NOT NEW.status AND NOT (${TASK_DISPLAY_CHANGED})
    BEGIN
      SELECT ${NOTICE_FUNCTION}(d.id, 'written')
      FROM main.dispatch_contexts d INDEXED BY idx_dispatch_active_task
      WHERE d.task_id = NEW.id AND d.status IN ('pending', 'dispatched');
      SELECT ${NOTICE_FUNCTION}(rd.dispatch_id, 'written')
      FROM main.remote_dispatches rd INDEXED BY idx_remote_dispatch_active_task
      WHERE rd.task_id = NEW.id AND rd.status IN ('pending', 'dispatched');
    END;
  `)
}
