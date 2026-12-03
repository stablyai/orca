import { digestPipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import type { ParallelBranchResult } from '../../../../shared/pipelines/v3/pipeline-parallel-contracts'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { ParallelAttempt } from './pipeline-parallel-state'

export function readParallelAgentStop(
  store: OrchestrationDb,
  attempt: ParallelAttempt,
  id: string | undefined
): ParallelBranchResult | undefined {
  if (!id || (attempt.agent && id !== attempt.agent.dispatchId)) {
    return undefined
  }
  const worker = store.getWorkerDispatch(id)
  if (
    worker?.state !== 'stopped' ||
    !store.isWorkerStopRequested(id) ||
    store.listHelperDispatchIds(id).length > 0
  ) {
    return undefined
  }
  return {
    state: 'failed',
    evidence: [
      {
        receiptId: `parallel-stop:${id}`,
        digest: digestPipelineJson({
          dispatchId: id,
          state: 'stopped',
          selector: attempt.selector
        })
      }
    ],
    usage: { agents: 1 }
  }
}
