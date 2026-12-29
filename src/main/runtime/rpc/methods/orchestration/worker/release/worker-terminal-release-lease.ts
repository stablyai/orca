import type { WorkerObservationRuntime } from '../../../../../orchestration/terminal-authority/release/worker-terminal-release-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { WorkerTerminalResourceRow } from '../../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import type { WorkerDispatchRow } from '../../../../../orchestration/db/orchestration-records'
import { resolveStructuredWorkerIdentity } from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { isStructuredWorkerHandle } from '../../../../../../../shared/orchestration/workers/structured-worker-handle'

export function workerTerminalLeaseIsCurrent(
  runtime: WorkerObservationRuntime,
  db: OrchestrationDb,
  dispatchId: string,
  resource: WorkerTerminalResourceRow,
  // Probe the live reminted handle; compare durable worker/resource handles only for stored identity.
  liveTerminalHandle: string
): boolean {
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  if (isStructuredWorkerHandle(resource.terminal_handle)) {
    return structuredWorkerTerminalLeaseIsCurrent(db, dispatchId, worker, resource)
  }
  const authority =
    runtime.parts.orchestration.getOrchestrationDispatchAuthority(liveTerminalHandle)
  // Exited PTYs keep identity/host evidence but cannot mint launch authority.
  return Boolean(
    worker?.agent_terminal_handle === resource.terminal_handle &&
    (authority
      ? resource.host_scope === JSON.stringify(authority.hostScope)
      : runtime.parts.registry.getTerminalLivenessVerdict(liveTerminalHandle)?.status ===
        'exited') &&
    db.workerStops.isDispatchProcessCurrent({
      dispatchId,
      paneKey: runtime.parts.records.getTerminalPaneKey(liveTerminalHandle),
      processIncarnation: runtime.parts.records.getTerminalProcessIncarnation(liveTerminalHandle)
    }) &&
    !db.terminalTransfers.workerTerminalResourceHasIdentityConflict(resource.id)
  )
}

/** Check durable pane/lineage identity independently of child liveness.
 * Requiring installed session records after restart would falsely retain requested releases as identity_unproven. */
function structuredWorkerTerminalLeaseIsCurrent(
  db: OrchestrationDb,
  dispatchId: string,
  worker: WorkerDispatchRow | undefined,
  resource: WorkerTerminalResourceRow
): boolean {
  const identity = resolveStructuredWorkerIdentity(resource.terminal_handle, db)
  return Boolean(
    worker?.agent_terminal_handle === resource.terminal_handle &&
    identity &&
    resource.host_scope === JSON.stringify(identity.hostScope) &&
    db.workerStops.isDispatchProcessCurrent({
      dispatchId,
      paneKey: identity.paneKey,
      processIncarnation: identity.processIncarnation
    }) &&
    !db.terminalTransfers.workerTerminalResourceHasIdentityConflict(resource.id)
  )
}
