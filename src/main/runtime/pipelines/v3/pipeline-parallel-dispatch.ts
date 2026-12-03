import type { ParallelWorkspaceBinding } from '../../../../shared/pipelines/v3/pipeline-parallel-contracts'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { PipelineV2LaunchRequest, PipelineV2Ports } from '../v2/pipeline-v2-execution'
import { pipelineV2WorkerPorts } from '../v2/pipeline-v2-worker-adapter'
import type { ParallelAttempt } from './pipeline-parallel-state'

export function pipelineParallelWorkerDispatch(
  runtime: OrcaRuntimeService,
  assertLaunch: (attempt: ParallelAttempt, request: PipelineV2LaunchRequest) => void | Promise<void>
) {
  const dispatch = pipelineV2WorkerPorts(runtime)
  return {
    settlement: dispatch.settlement,
    start: (
      attempt: ParallelAttempt,
      workspace: ParallelWorkspaceBinding,
      ...[request, spec, prepared]: Parameters<PipelineV2Ports['startInvocation']>
    ) => {
      const { scope, invocationId } = attempt.selector
      if (
        request.runId !== scope.runId ||
        request.invocation.id !== invocationId ||
        request.invocation.visitId !== scope.visitId ||
        request.invocation.stageId !== attempt.pin.stageId ||
        request.workspace.id !== workspace.id ||
        request.workspace.instanceId !== workspace.instanceId ||
        request.workspace.hostId !== workspace.hostId ||
        request.workspace.projectId !== workspace.projectId
      ) {
        throw new Error('pipeline_parallel_dispatch_mismatch')
      }
      return pipelineV2WorkerPorts(
        runtime,
        undefined,
        (current) => assertLaunch(attempt, current),
        false
      ).startInvocation(request, spec, prepared)
    }
  }
}
