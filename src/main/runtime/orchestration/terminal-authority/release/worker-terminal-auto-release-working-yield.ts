import type { WorkerTerminalReleaseRuntime } from './worker-terminal-release-runtime'
import type { WorkerTerminalResourceRow } from './worker-terminal-ownership'

/** An automatic close yields to an agent working again, as after a follow-up; its countdown restarts when it rests.
 *  The yield ends once post-settlement deferral passes the hard bound, so a retry loop cannot
 *  keep a settled worker alive forever. Checked just before the close, after the output reference committed. */
export function yieldAutoReleaseToWorkingAgent(
  runtime: WorkerTerminalReleaseRuntime,
  resource: WorkerTerminalResourceRow,
  nowMs = Date.now()
): WorkerTerminalResourceRow {
  if (
    !resource.auto_release_at ||
    resource.auto_release_dispatch_id !== resource.owner_dispatch_id ||
    !runtime.isWorkerAgentInTurn(resource) ||
    runtime.getOrchestrationDb().autoReleaseDeferralExpired(resource.id, nowMs)
  ) {
    return resource
  }
  const db = runtime.getOrchestrationDb()
  db.deferWorkerTerminalAutoRelease(resource.id, nowMs)
  return db.getWorkerTerminalResource(resource.id) ?? resource
}
