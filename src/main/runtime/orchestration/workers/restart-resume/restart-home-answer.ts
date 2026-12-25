import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  holdRestartedWorker,
  onRestartHoldAnswer,
  settleRestartHold
} from '../../federation/wake/restart-holds'
import type { HomeAnswer } from './restart-resume-holds'

type HomeRuntime = { getOrchestrationDb(): OrchestrationDb }

/**
 * Work another Orca placed here (a peer Run) resumes after a restart only once that Orca says go:
 * while this host was gone it may have resumed the work elsewhere. Null for this host's own work.
 */
export function awaitHomeAnswer(
  runtime: HomeRuntime,
  dispatchId: string
): Promise<HomeAnswer> | null {
  const db = runtime.getOrchestrationDb()
  const taskId = db.dispatches.getDispatchContextById(dispatchId)?.task_id
  const runId = taskId ? db.tasks.getTask(taskId)?.run_id : undefined
  if (!runId || !db.peerRuns.getPeerRun(runId)) {
    return null
  }
  const { holdId } = holdRestartedWorker(runtime, { dispatchId, heldAt: new Date().toISOString() })
  return new Promise((resolve) => {
    let answered = false
    let unsubscribe: (() => void) | undefined
    // An answer given before this subscribed is replayed during the call itself.
    unsubscribe = onRestartHoldAnswer(runtime, (answer) => {
      if (answered || answer.holdId !== holdId) {
        return
      }
      answered = true
      unsubscribe?.()
      resolve({ verdict: answer.verdict, settle: () => settleRestartHold(runtime, holdId) })
    })
    if (answered) {
      unsubscribe()
    }
  })
}
