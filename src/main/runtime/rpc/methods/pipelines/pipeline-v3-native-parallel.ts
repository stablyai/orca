import {
  decodePipelineJson,
  digestPipelineJson
} from '../../../../../shared/pipelines/v3/canonical-json'
import type { ParallelScope } from '../../../../../shared/pipelines/v3/pipeline-parallel-contracts'
import {
  loadWorkflowParallel,
  workflowParallelScope
} from '../../../pipelines/v3/workflow-parallel-admission'
import type { RpcContext } from '../../core'
import { assertPipelineV2Project } from './pipeline-v2-template-source'
import { pipelineV3ParallelMethods } from './pipeline-v3-parallel-methods'

async function authorizeParallelScope(ctx: RpcContext, scope: ParallelScope) {
  const service = ctx.runtime.pipelineRuntime
  const run = await service.store.getV2(scope.runId)
  assertPipelineV2Project(ctx, run.workspace.projectId)
  const visit = run.visits.find(({ id }) => id === scope.visitId)
  const loaded = visit && (await loadWorkflowParallel(service.store.templatesV3, run, visit))
  if (
    !loaded ||
    digestPipelineJson(workflowParallelScope(loaded.binding, run, visit)) !==
      digestPipelineJson(scope)
  ) {
    throw new Error('pipeline_not_found')
  }
  await service.assertWorkspace(run.workspace)
  return service
}

export const PIPELINE_V3_NATIVE_PARALLEL_METHODS = pipelineV3ParallelMethods(decodePipelineJson, {
  read: async (ctx, scope) => (await authorizeParallelScope(ctx, scope)).store.parallelV3,
  preserve: async (ctx, input) => {
    const service = ctx.runtime.pipelineRuntime
    const view = await service.controller.withInvocationLock(
      input.attempt.scope.runId,
      async () => {
        await authorizeParallelScope(ctx, input.attempt.scope)
        if (ctx.callerScope && ctx.callerScope.kind !== 'owner') {
          throw new Error('permission_denied')
        }
        ctx.assertCurrentAuthorization?.()
        return service.workflowParallelV3.preserve(input)
      },
      input.disposition.kind !== 'preserve'
    )
    service.wake()
    return view
  }
})
