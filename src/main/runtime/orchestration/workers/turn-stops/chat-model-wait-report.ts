import { chatWorkerDispatches } from './chat-worker-error-escalation'
import { reportWorkerModelWait, type WorkerModelWaitNotice } from './worker-model-wait-report'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

/** True once every open worker Dispatch on the chat has the notice in mail, or needs none. */
export function reportChatModelWait(
  deps: WorkerTurnStopReportDeps,
  sessionId: string,
  notice: Omit<WorkerModelWaitNotice, 'from'>
): boolean {
  try {
    const db = deps.getDb()
    if (!db) {
      return false
    }
    let sent = true
    for (const { dispatch, from } of chatWorkerDispatches(sessionId, db)) {
      sent =
        reportWorkerModelWait(db, { kind: 'local', dispatch }, { ...notice, from }, deps) && sent
    }
    return sent
  } catch (error) {
    console.warn('[orchestration] chat model-wait report failed', sessionId, error)
    return false
  }
}
