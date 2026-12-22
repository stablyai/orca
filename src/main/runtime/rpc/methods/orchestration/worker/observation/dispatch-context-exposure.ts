import { parseWorkerTerminalHostScope } from '../../../../../../../shared/orchestration/workers/worker-terminal-host-scope'
import type { DispatchContextRow } from '../../../../../orchestration/db/orchestration-records'
import type { OrchestrationWorkerReadFallbackReason } from '../../../../../../../shared/orchestration/workers/orchestration-worker-output'

// Hide authority hashes and decode host_scope; emit one camelCase shape matching exposeWorker.
export function exposeDispatchContext(dispatch: DispatchContextRow) {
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

/** The agent CLI's own id for the Dispatch's conversation; null with why when none is proven, so a caller can fail closed. */
export function exposeProviderSession(
  providerSessionId: string | null,
  unavailable:
    | Extract<OrchestrationWorkerReadFallbackReason, 'session_not_reported'>
    | 'session_not_reported_by_server'
) {
  return {
    providerSessionId,
    providerSessionIdUnavailable: providerSessionId === null ? unavailable : null
  }
}
