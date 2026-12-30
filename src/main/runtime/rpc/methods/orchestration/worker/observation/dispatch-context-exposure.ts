import { parseWorkerTerminalHostScope } from '../../../../../../../shared/orchestration/workers/worker-terminal-host-scope'
import {
  orchestrationReader,
  readUntilAborted
} from '../../../../../orchestration/db/reader-worker/orchestration-reader-client'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { DispatchContextRow } from '../../../../../orchestration/db/orchestration-records'

// Queue time included; the reader's own timeout starts only once a read runs.
const SUCCESSOR_READ_DEADLINE_MS = 3_000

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

/** The newest Dispatch that continued this one, null when none did, absent when it could not be read in time. */
export async function readDispatchSuccessor(
  db: OrchestrationDb,
  dispatchId: string
): Promise<{ followedBy?: string | null }> {
  const deadline = AbortSignal.timeout(SUCCESSOR_READ_DEADLINE_MS)
  try {
    const { lineages } = await readUntilAborted(
      orchestrationReader().read(db, 'workerLineageRows', { dispatchIds: [dispatchId] }, deadline),
      deadline
    )
    const latestId = lineages.get(dispatchId)?.latest.id
    return { followedBy: latestId === dispatchId ? null : latestId }
  } catch (error) {
    console.warn(`[orchestration] successor read for ${dispatchId} failed:`, error)
    return {}
  }
}
