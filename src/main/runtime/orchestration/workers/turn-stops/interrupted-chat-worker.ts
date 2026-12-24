import type { OrchestrationDb } from '../../db/orchestration-db'
import { observeWorker } from './worker-presence-report'
import type { WorkerTurnStopDispatch, WorkerTurnStopReportDeps } from './worker-turn-stop-report'

export function reportInterruptedChatWorker(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  from: string,
  sessionId: string,
  turnId: string,
  deps: WorkerTurnStopReportDeps
) {
  const fence = `interrupted:${sessionId}:${turnId}`
  observeWorker(
    db,
    target,
    {
      presence: 'at-rest',
      fence,
      legacyStopKey: fence,
      rest: { from, reason: 'interrupted', lastOutput: undefined }
    },
    deps
  )
}
