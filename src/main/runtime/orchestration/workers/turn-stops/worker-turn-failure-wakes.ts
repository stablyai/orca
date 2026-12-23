import type { OrchestrationDb } from '../../db/orchestration-db'
import { listReturnedPlainMail } from '../../db/messages/plain-dispatch-mail'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

/** After the failure commits: wake the escalation's readers, and the worker for mail returned to its address. */
export function wakeAfterTurnFailure(
  db: OrchestrationDb,
  dispatchId: string,
  escalated: readonly [string, string][],
  reportId: string,
  notify: WorkerTurnStopReportDeps['notify']
): void {
  const returned = listReturnedPlainMail(db, dispatchId).map(
    ({ address, type }): [string, string] => [address, type]
  )
  for (const [handle, type] of [...escalated, ...returned]) {
    try {
      notify(handle, type, reportId)
    } catch (error) {
      console.warn('[orchestration] waking for a failed worker turn failed', handle, error)
    }
  }
}
