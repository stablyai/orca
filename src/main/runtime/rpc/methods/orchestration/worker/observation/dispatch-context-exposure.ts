import { parseWorkerTerminalHostScope } from '../../../../../../../shared/orchestration/workers/worker-terminal-host-scope'
import { resolveWorkerLineage } from '../../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { DispatchContextRow } from '../../../../../orchestration/db/orchestration-records'

// Hide authority hashes and decode host_scope; emit one camelCase shape matching exposeWorker.
export function exposeDispatchContext(
  dispatch: DispatchContextRow,
  followedBy: string | null = null
) {
  return {
    id: dispatch.id,
    runId: dispatch.run_id,
    taskId: dispatch.task_id,
    // Keep dispatch.task_id beside the rename because shipped CLIs still read it.
    task_id: dispatch.task_id,
    contractVersion: dispatch.contract_version,
    assigneeHandle: dispatch.assignee_handle,
    assigneePaneKey: dispatch.assignee_pane_key,
    processIncarnation: dispatch.process_incarnation,
    capabilityRevokedAt: dispatch.capability_revoked_at,
    retryOfDispatchId: dispatch.retry_of_dispatch_id,
    creatorDispatchId: dispatch.creator_dispatch_id,
    followUpOf: dispatch.follow_up_of_dispatch_id,
    // The Dispatch that continues this one's worker after a send to it, when this one has settled.
    followedBy,
    hostScope: parseWorkerTerminalHostScope(dispatch.host_scope),
    status: dispatch.status,
    failureCount: dispatch.failure_count,
    lastFailure: dispatch.last_failure,
    terminationReason: dispatch.termination_reason,
    depth: dispatch.depth,
    dispatchedAt: dispatch.dispatched_at,
    completedAt: dispatch.completed_at,
    createdAt: dispatch.created_at,
    lastHeartbeatAt: dispatch.last_heartbeat_at,
    progressNote: dispatch.progress_note,
    progressUpdatedAt: dispatch.progress_updated_at
  }
}

/** The newest Dispatch of this one's worker, when a send to it started another. */
export function followedByOf(db: OrchestrationDb, dispatchId: string): string | null {
  const latest = resolveWorkerLineage(db, dispatchId)?.latest.id
  return latest && latest !== dispatchId ? latest : null
}

/** Status and successor from one read, so an observation that awaited cannot pair an old status with a new successor. */
export function exposeDispatchContextWithSuccessor(
  db: OrchestrationDb,
  dispatch: DispatchContextRow
) {
  const current = db.getDispatchContextById(dispatch.id) ?? dispatch
  return exposeDispatchContext(current, followedByOf(db, current.id))
}
