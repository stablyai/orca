import type Database from '../../../sqlite/sync-database'
import { sessionIdFromStructuredWorkerIncarnation } from '../terminal-authority/structured-sessions/structured-worker-incarnation'
import { remoteWorkerDockCandidateSql } from './remote-owned/remote-worker-dock-candidate'
import { sharedTaskResultSql } from './dispatch-context/dispatch-worker-result'

const NOTICE_FUNCTION = 'orca_worker_status_changed'
const DELETE_NOTICE_FUNCTION = 'orca_worker_status_deleted'
const ARMED_AUTO_RELEASE_FUNCTION = 'orca_armed_auto_release_changed'
const REMOTE_DOCK_FUNCTION = 'orca_remote_worker_dock_changed'
const REMOTE_DOCK_CHANGED = [
  'creator_orca_session_id',
  'status',
  'worker_state',
  'task_settled_here',
  'agent',
  'last_failure',
  'updated_at',
  'worktree_id',
  'progress_note',
  'progress_updated_at'
]
  .map((column) => `OLD.${column} IS NOT NEW.${column}`)
  .join(' OR ')

const SHARED_RESULT_CHANGED = `(${sharedTaskResultSql('OLD.result')}) IS NOT (${sharedTaskResultSql('NEW.result')})`
const TASK_DISPLAY_CHANGED = `OLD.spec IS NOT NEW.spec OR OLD.task_title IS NOT NEW.task_title
  OR OLD.display_name IS NOT NEW.display_name OR (${SHARED_RESULT_CHANGED})`

const REMOTE_WORKER_NOTICE_TRIGGERS = `
    -- A paired server's own Dispatch: its insert is 'written', as it creates no Dispatch here.
    CREATE TEMP TRIGGER IF NOT EXISTS orca_remote_dispatch_insert_notice
    AFTER INSERT ON main.remote_dispatches
    BEGIN
      SELECT ${NOTICE_FUNCTION}(NEW.dispatch_id, 'written');
      SELECT ${REMOTE_DOCK_FUNCTION}(NEW.creator_orca_session_id, 0);
      SELECT ${REMOTE_DOCK_FUNCTION}(NEW.creator_orca_session_id, 2) WHERE ${remoteWorkerDockCandidateSql('NEW')};
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_remote_dispatch_update_notice
    AFTER UPDATE ON main.remote_dispatches
    BEGIN
      SELECT ${NOTICE_FUNCTION}(NEW.dispatch_id, 'written');
      SELECT ${REMOTE_DOCK_FUNCTION}(NEW.creator_orca_session_id, 0)
        WHERE (${REMOTE_DOCK_CHANGED}) OR OLD.last_report IS NOT NEW.last_report
          OR (NEW.task_settled_here <> 0 AND OLD.stop_owed IS NOT NEW.stop_owed);
      SELECT ${REMOTE_DOCK_FUNCTION}(OLD.creator_orca_session_id, 0)
        WHERE OLD.creator_orca_session_id IS NOT NEW.creator_orca_session_id;
      SELECT ${REMOTE_DOCK_FUNCTION}(NEW.creator_orca_session_id, CASE
          WHEN OLD.status IS NOT NEW.status OR OLD.worker_state IS NOT NEW.worker_state
            OR OLD.task_settled_here IS NOT NEW.task_settled_here
            OR OLD.creator_orca_session_id IS NOT NEW.creator_orca_session_id THEN 2 ELSE 1 END)
        WHERE (${REMOTE_DOCK_CHANGED}) AND (${remoteWorkerDockCandidateSql('NEW')}
          OR (${remoteWorkerDockCandidateSql('OLD')} AND OLD.creator_orca_session_id IS NEW.creator_orca_session_id));
      SELECT ${REMOTE_DOCK_FUNCTION}(OLD.creator_orca_session_id, 2)
        WHERE ${remoteWorkerDockCandidateSql('OLD')} AND OLD.creator_orca_session_id IS NOT NEW.creator_orca_session_id;
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_remote_dispatch_delete_notice
    AFTER DELETE ON main.remote_dispatches
    BEGIN
      SELECT ${DELETE_NOTICE_FUNCTION}(OLD.dispatch_id, NULL);
      SELECT ${REMOTE_DOCK_FUNCTION}(OLD.creator_orca_session_id, 0);
      SELECT ${REMOTE_DOCK_FUNCTION}(OLD.creator_orca_session_id, 2) WHERE ${remoteWorkerDockCandidateSql('OLD')};
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_remote_question_insert_notice
    AFTER INSERT ON main.remote_owned_questions
    BEGIN
      SELECT ${REMOTE_DOCK_FUNCTION}(creator_orca_session_id, 0)
      FROM main.remote_dispatches WHERE dispatch_id = NEW.dispatch_id;
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_remote_question_update_notice
    AFTER UPDATE ON main.remote_owned_questions WHEN OLD.ended IS NOT NEW.ended
    BEGIN
      SELECT ${REMOTE_DOCK_FUNCTION}(creator_orca_session_id, 0)
      FROM main.remote_dispatches WHERE dispatch_id = NEW.dispatch_id;
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_remote_question_delete_notice
    AFTER DELETE ON main.remote_owned_questions
    BEGIN
      SELECT ${REMOTE_DOCK_FUNCTION}(creator_orca_session_id, 0)
      FROM main.remote_dispatches WHERE dispatch_id = OLD.dispatch_id;
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_remote_dock_link_notice
    AFTER UPDATE ON main.remote_run_links
    WHEN OLD.state IS NOT NEW.state
    BEGIN
      SELECT ${REMOTE_DOCK_FUNCTION}(creator_orca_session_id, 2) FROM (
        SELECT DISTINCT creator_orca_session_id FROM main.remote_dispatches
        WHERE conversation_id = NEW.conversation_id AND status IN ('pending', 'dispatched')
      );
    END;`

/** What a write did to a Dispatch's rows: a new Dispatch, a change to one, a progress-only note, or a removal. */
export type DispatchRowChange = 'inserted' | 'written' | 'progress' | 'deleted'

/** A null `dispatchId`: any Dispatch, as a reset deletes them all. `workerSessionId`: a deleted row's
 *  structured worker, which no later read of the row can name. */
export type DispatchRowNotice = (
  dispatchId: string | null,
  change: DispatchRowChange,
  workerSessionId?: string | null
) => void

/**
 * Calls `notice` for writes to a Dispatch, its worker or its terminal resource, plus Task changes
 * reflected in that Dispatch. Readers hear of a settlement even without an agent phase change.
 * TEMP triggers live on this connection and use UPDATE without a column list so migrations can drop
 * columns. They also fire inside transactions that later roll back.
 */
export function installWorkerStatusNotice(
  db: Database.Database,
  notice: DispatchRowNotice,
  onArmedAutoReleaseChanged: () => void,
  onRemoteDockChanged: (sessionId: string, dockChange: 0 | 1 | 2) => void
): void {
  const tell = (
    dispatchId: unknown,
    change: DispatchRowChange,
    workerSessionId?: string | null
  ) => {
    try {
      notice(typeof dispatchId === 'string' ? dispatchId : null, change, workerSessionId)
    } catch (error) {
      // A throw here would fail the write that fired it.
      console.warn('[orchestration] worker status notice failed', error)
    }
    return null
  }
  db.function(NOTICE_FUNCTION, (dispatchId: unknown, change: unknown) =>
    tell(dispatchId, change === 'inserted' ? change : 'written')
  )
  db.function(DELETE_NOTICE_FUNCTION, (dispatchId: unknown, incarnation: unknown) =>
    tell(
      dispatchId,
      'deleted',
      typeof incarnation === 'string' ? sessionIdFromStructuredWorkerIncarnation(incarnation) : null
    )
  )
  db.function(REMOTE_DOCK_FUNCTION, (sessionId: unknown, invalidateDock: unknown) => {
    try {
      if (typeof sessionId === 'string') {
        onRemoteDockChanged(sessionId, invalidateDock === 2 ? 2 : invalidateDock === 1 ? 1 : 0)
      }
    } catch (error) {
      console.warn('[orchestration] remote worker dock notice failed', error)
    }
    return null
  })
  db.function(ARMED_AUTO_RELEASE_FUNCTION, () => {
    try {
      onArmedAutoReleaseChanged()
    } catch (error) {
      console.warn('[orchestration] armed auto-release cache notice failed', error)
    }
    return null
  })
  db.exec(`
    CREATE TEMP TRIGGER IF NOT EXISTS orca_dispatch_insert_notice
    AFTER INSERT ON main.dispatch_contexts
    BEGIN
      SELECT ${NOTICE_FUNCTION}(NEW.id, 'inserted');
      SELECT ${REMOTE_DOCK_FUNCTION}(creator_orca_session_id, 2)
        FROM main.remote_dispatches WHERE dispatch_id = NEW.id;
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_dispatch_update_notice
    AFTER UPDATE ON main.dispatch_contexts
    BEGIN SELECT ${NOTICE_FUNCTION}(NEW.id, 'written'); END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_dispatch_delete_notice
    AFTER DELETE ON main.dispatch_contexts
    BEGIN
      SELECT ${DELETE_NOTICE_FUNCTION}(OLD.id, OLD.process_incarnation);
      SELECT ${REMOTE_DOCK_FUNCTION}(creator_orca_session_id, 2)
        FROM main.remote_dispatches WHERE dispatch_id = OLD.id;
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_worker_insert_notice
    AFTER INSERT ON main.worker_dispatches
    BEGIN SELECT ${NOTICE_FUNCTION}(NEW.dispatch_id, 'written'); END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_worker_update_notice
    AFTER UPDATE ON main.worker_dispatches
    BEGIN SELECT ${NOTICE_FUNCTION}(NEW.dispatch_id, 'written'); END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_worker_delete_notice
    AFTER DELETE ON main.worker_dispatches
    BEGIN SELECT ${DELETE_NOTICE_FUNCTION}(OLD.dispatch_id, NULL); END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_worker_resource_insert_notice
    AFTER INSERT ON main.worker_terminal_resources
    BEGIN
      SELECT ${ARMED_AUTO_RELEASE_FUNCTION}()
        WHERE NEW.auto_release_dispatch_id = NEW.owner_dispatch_id
          AND NEW.ownership_state = 'owned'
          AND NEW.release_state = 'not_requested';
      SELECT ${NOTICE_FUNCTION}(NEW.owner_dispatch_id, 'written');
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_worker_resource_update_notice
    AFTER UPDATE ON main.worker_terminal_resources
    BEGIN
      SELECT ${ARMED_AUTO_RELEASE_FUNCTION}()
        WHERE (
            (
              OLD.auto_release_dispatch_id = OLD.owner_dispatch_id
              AND OLD.ownership_state = 'owned'
              AND OLD.release_state = 'not_requested'
            )
            OR (
              NEW.auto_release_dispatch_id = NEW.owner_dispatch_id
              AND NEW.ownership_state = 'owned'
              AND NEW.release_state = 'not_requested'
            )
          )
          AND (
            OLD.pane_key IS NOT NEW.pane_key
            OR OLD.owner_dispatch_id IS NOT NEW.owner_dispatch_id
            OR OLD.auto_release_dispatch_id IS NOT NEW.auto_release_dispatch_id
            OR OLD.ownership_state IS NOT NEW.ownership_state
            OR OLD.release_state IS NOT NEW.release_state
          );
      SELECT ${NOTICE_FUNCTION}(OLD.owner_dispatch_id, 'written')
        WHERE OLD.owner_dispatch_id IS NOT NEW.owner_dispatch_id;
      SELECT ${NOTICE_FUNCTION}(NEW.owner_dispatch_id, 'written');
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS orca_worker_resource_delete_notice
    AFTER DELETE ON main.worker_terminal_resources
    BEGIN
      SELECT ${ARMED_AUTO_RELEASE_FUNCTION}()
        WHERE OLD.auto_release_dispatch_id = OLD.owner_dispatch_id
          AND OLD.ownership_state = 'owned'
          AND OLD.release_state = 'not_requested';
      SELECT ${DELETE_NOTICE_FUNCTION}(OLD.owner_dispatch_id, OLD.process_incarnation);
    END;
    ${REMOTE_WORKER_NOTICE_TRIGGERS}
    CREATE TEMP TRIGGER IF NOT EXISTS orca_task_display_update_notice
    AFTER UPDATE ON main.tasks
    WHEN ${TASK_DISPLAY_CHANGED}
    BEGIN
      SELECT ${NOTICE_FUNCTION}(d.id, 'written') FROM main.dispatch_contexts d WHERE d.task_id = NEW.id;
      SELECT ${NOTICE_FUNCTION}(rd.dispatch_id, 'written') FROM main.remote_dispatches rd
      WHERE rd.task_id = NEW.id;
      SELECT ${REMOTE_DOCK_FUNCTION}(rd.creator_orca_session_id, 0) FROM main.remote_dispatches rd
      WHERE rd.task_id = NEW.id;
      SELECT ${REMOTE_DOCK_FUNCTION}(rd.creator_orca_session_id, 1) FROM main.remote_dispatches rd
      WHERE rd.task_id = NEW.id AND ${remoteWorkerDockCandidateSql('rd')};
    END;
    -- A settled Dispatch owns its lifecycle. The Dispatch write that settles an attempt already notifies it.
    CREATE TEMP TRIGGER IF NOT EXISTS orca_task_lifecycle_update_notice
    AFTER UPDATE ON main.tasks
    WHEN OLD.status IS NOT NEW.status AND NOT (${TASK_DISPLAY_CHANGED})
    BEGIN
      SELECT ${NOTICE_FUNCTION}(d.id, 'written')
      FROM main.dispatch_contexts d INDEXED BY idx_dispatch_active_task
      WHERE d.task_id = NEW.id AND d.status IN ('pending', 'dispatched');
      SELECT ${REMOTE_DOCK_FUNCTION}(rd.creator_orca_session_id, 0)
      FROM main.remote_placements p JOIN main.remote_dispatches rd ON rd.dispatch_id = p.dispatch_id
      WHERE p.task_id = NEW.id AND p.state = 'accepted'
        AND (OLD.status IN ('completed', 'failed')) <> (NEW.status IN ('completed', 'failed'));
      SELECT ${NOTICE_FUNCTION}(rd.dispatch_id, 'written')
      FROM main.remote_placements p
      JOIN main.remote_dispatches rd ON rd.dispatch_id = p.dispatch_id
      WHERE p.task_id = NEW.id AND p.state = 'accepted'
        AND rd.status IN ('pending', 'dispatched') AND rd.task_settled_here <> 2
        AND (rd.worker_state IS NULL
          OR rd.worker_state NOT IN ('succeeded', 'failed', 'stopped', 'abandoned'));
    END;
  `)
}
