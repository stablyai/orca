import type { OrchestrationDb } from '../orchestration-db'
import { workerStartOptions } from '../../workers/launch/worker-launch-observation'

/** Whether Orca tied this Dispatch to its question because it was the only one open; nobody asked. */
export function isQuestionLinkInferred(db: OrchestrationDb, dispatchId: string): boolean {
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  return worker !== undefined && workerStartOptions(worker.start_options).questionInferred === true
}

/** An agent named the Dispatch's question: from now on no other one replaces it. */
export function clearInferredQuestionLink(db: OrchestrationDb, dispatchId: string): void {
  if (isQuestionLinkInferred(db, dispatchId)) {
    db.workerDispatches.mergeWorkerStartOptions(dispatchId, (json) => {
      const { questionInferred: _inferred, ...options } = workerStartOptions(json)
      return JSON.stringify(options)
    })
  }
}
