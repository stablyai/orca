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
  // Only the escalation's readers carry its id: a failed wake retries the message that id names.
  const wakes = [
    ...escalated.map(([handle, type]) => ({ handle, type, id: reportId })),
    ...listReturnedPlainMail(db, dispatchId).map(({ address, type }) => ({
      handle: address,
      type,
      id: undefined
    }))
  ]
  for (const { handle, type, id } of wakes) {
    try {
      notify(handle, type, id)
    } catch (error) {
      console.warn('[orchestration] waking for a failed worker turn failed', handle, error)
    }
  }
}
