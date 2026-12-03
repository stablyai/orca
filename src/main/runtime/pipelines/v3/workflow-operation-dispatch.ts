import type { PipelineV2Run } from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { PipelineStorePort } from '../pipeline-store-port'
import { isWorkflowOperationRun } from './workflow-operation-plan'

export type WorkflowOperationDispatch = (
  run: PipelineV2Run,
  mode: 'advance' | 'restore',
  settlementRequestId?: string
) => Promise<void>

export async function dispatchWorkflowOperation(
  store: PipelineStorePort,
  run: PipelineV2Run,
  dispatch: WorkflowOperationDispatch | undefined,
  mode: 'advance' | 'restore'
): Promise<boolean> {
  if (!isWorkflowOperationRun(run)) {
    return false
  }
  if (dispatch) {
    await dispatch(run, mode)
  } else if (run.state === 'running') {
    await store.commandV2(
      run.id,
      {
        requestId: `operation-unsupported:${run.id}:${run.revision}`,
        expectedRevision: run.revision,
        expectedInstanceId: run.workspace.instanceId,
        command: { kind: 'uncertain', reason: 'pipeline_contract_unsupported operation.argv@1' }
      },
      { currentVisitId: run.currentVisitId, activeInvocationId: run.activeInvocationId }
    )
  }
  return true
}
