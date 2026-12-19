import type { DispatchContextRow } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDb } from '../orchestration-db'
import { workerTerminalProcessBootId } from '../../terminal-authority/release/worker-terminal-boot-exit-proof'

export function handoffDispatch(
  db: OrchestrationDb,
  previous: DispatchContextRow,
  target: {
    handle: string
    paneKey: string
    processIncarnation: string
    launchTokenHash: string
    worktreeId: string
    hostScope: string
  }
): Pick<DispatchContextRow, 'id' | 'task_id' | 'status' | 'assignee_handle'> {
  const id = previous.id
  db.db.exec('BEGIN IMMEDIATE')
  try {
    const dispatch = db.getDispatchContextById(id)
    const worker = db.getWorkerDispatch(id)
    const resource = db.getWorkerTerminalResourceByOwner(id)
    if (
      !dispatch ||
      dispatch.consumer_generation !== previous.consumer_generation ||
      dispatch.assignee_handle !== previous.assignee_handle ||
      dispatch.process_incarnation !== previous.process_incarnation ||
      (dispatch.status !== 'pending' && dispatch.status !== 'dispatched') ||
      dispatch.capability_revoked_at ||
      (worker &&
        (worker.state !== 'ready' ||
          worker.agent_terminal_handle !== dispatch.assignee_handle ||
          worker.worktree_id !== target.worktreeId))
    ) {
      throw new OrchestrationError(
        'dispatch_inactive',
        'The Dispatch is no longer active or the worker is changing state.'
      )
    }
    if (
      dispatch.assignee_orca_session_id ||
      db.getFederatedDispatch(id) ||
      db.findActiveDispatchForAssignee(target.handle, target.paneKey) ||
      db.getWorkerTerminalResourceByHandle(target.handle) ||
      db.getCurrentRunForPane(target.paneKey)
    ) {
      throw new OrchestrationError(
        'invalid_argument',
        'Only a local terminal Dispatch can move to an unassigned terminal.'
      )
    }
    if (resource) {
      if (
        !worker ||
        resource.terminal_handle !== dispatch.assignee_handle ||
        resource.process_incarnation !== dispatch.process_incarnation ||
        !['owned', 'external'].includes(resource.ownership_state) ||
        !['not_requested', 'retained'].includes(resource.release_state)
      ) {
        throw new OrchestrationError(
          'dispatch_inactive',
          'Worker terminal custody changed before handoff.'
        )
      }
      // A separately launched terminal must never inherit automatic close or resume of the old process.
      db.db
        .prepare(`UPDATE worker_terminal_resources SET terminal_handle=?,pane_key=?,process_incarnation=?,
        process_boot_id=?,endpoint_incarnation=?,host_scope=?,ownership_state='external',
        release_state='not_requested',retained_reason='external_terminal',resume_session=NULL,
        auto_release_at=NULL,auto_release_dispatch_id=NULL,updated_at=datetime('now')
        WHERE id=?`)
        .run(
          target.handle,
          target.paneKey,
          target.processIncarnation,
          workerTerminalProcessBootId(target.hostScope, target.processIncarnation),
          target.processIncarnation,
          target.hostScope,
          resource.id
        )
    }
    db.db
      .prepare(`UPDATE dispatch_contexts SET assignee_handle=?,assignee_pane_key=?,process_incarnation=?,
      host_scope=?,launch_token_hash=?,consumer_generation=consumer_generation+1 WHERE id=?`)
      .run(
        target.handle,
        target.paneKey,
        target.processIncarnation,
        target.hostScope,
        target.launchTokenHash,
        id
      )
    if (worker) {
      db.db
        .prepare(
          "UPDATE worker_dispatches SET agent_terminal_handle=?,updated_at=datetime('now') WHERE dispatch_id=?"
        )
        .run(target.handle, id)
    }
    db.fenceUnacknowledgedMailboxDeliveries(`dispatch:${id}`)
    db.db.exec('COMMIT')
    return {
      id,
      task_id: dispatch.task_id,
      status: dispatch.status,
      assignee_handle: target.handle
    }
  } catch (error) {
    db.db.exec('ROLLBACK')
    throw error
  }
}
