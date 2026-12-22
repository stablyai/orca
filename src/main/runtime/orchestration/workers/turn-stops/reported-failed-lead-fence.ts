import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  hasRelayedWorkerReport,
  readWorkerPresence
} from '../../db/worker-presence/worker-presence-store'
import type { WorkerRest } from './worker-presence-report'
import {
  failedLeadTurnFence,
  stopReportId,
  workerTurnStopDispatchId,
  type WorkerTurnStopDispatch
} from './worker-turn-stop-report'

/** The fence of this errored turn's failed-lead report, when one already reached the coordinator. */
export function reportedFailedLeadFence(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  row: AgentStatusIpcPayload,
  reason: WorkerRest['reason']
): string | null {
  if (reason !== 'errored' || !row.mainAgent) {
    return null
  }
  const fence = failedLeadTurnFence(row.mainAgent.stateStartedAt)
  const dispatchId = workerTurnStopDispatchId(target)
  const id = stopReportId(dispatchId, fence)
  const reported =
    target.kind === 'local'
      ? db.getMessageById(id) !== undefined
      : hasRelayedWorkerReport(db, dispatchId, id)
  return reported ? fence : null
}

/** Preserve an older build's report when the same stopped terminal survives an upgrade. */
export function terminalLimitFence(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  at: number,
  processFence: string
): string {
  const current = readWorkerPresence(db, workerTurnStopDispatchId(target))
  return current?.fence === processFence ? processFence : failedLeadTurnFence(at)
}
