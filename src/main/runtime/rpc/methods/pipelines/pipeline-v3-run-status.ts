import { defineMethod, type RpcContext } from '../../core'
import { WorkflowRunStatusParams } from '../../../../../shared/rpc-contract/pipeline-v3-template-params'
import { WorkflowContractUnsupported } from '../../../../../shared/pipelines/v3/workflow-contract'
import { isWorkflowCompositionRun } from '../../../../../shared/pipelines/v3/workflow-command-profile'
import type { WorkflowRuntimeResolvers } from './pipeline-v3-template-methods'
import type { WorkflowEngineEnvironment } from '../../../pipelines/v3/workflow-native-run-binding'
import { assertPipelineV2Project } from './pipeline-v2-template-source'
import { statusNativeWorkflow } from '../../../pipelines/v3/workflow-native-lanes'
import { isWorkflowOperationRun } from '../../../pipelines/v3/workflow-operation-plan'
import { statusWorkflowOperation } from '../../../pipelines/v3/workflow-operation-status'

export function pipelineV3RunStatusMethod(
  resolvers: WorkflowRuntimeResolvers,
  environment: (ctx: RpcContext) => WorkflowEngineEnvironment
) {
  return defineMethod({
    name: 'pipeline.v3.run.status',
    params: WorkflowRunStatusParams,
    permission: 'workspace',
    handler: async (input, ctx) => {
      assertPipelineV2Project(ctx, input.projectId, input.expectedRuntimeId)
      const run = await environment(ctx).store.getV2(input.runId)
      if (run.workspace.projectId !== input.projectId) {
        throw new Error('pipeline_not_found')
      }
      if (input.expectedInstanceId && run.workspace.instanceId !== input.expectedInstanceId) {
        throw new Error('pipeline_workspace_instance_changed')
      }
      const parallel = await resolvers.parallelRuntime?.(ctx).status(input.projectId, input.runId)
      if (parallel) {
        return { contractVersion: 3 as const, ...parallel }
      }
      if (isWorkflowOperationRun(run) || isWorkflowCompositionRun(run.id)) {
        const env = resolvers.operationRuntime?.(ctx)
        if (!env) {
          throw new WorkflowContractUnsupported('operation.argv@1', 'resume')
        }
        const status = await statusWorkflowOperation(env, input.projectId, input.runId)
        const decisions = await ctx.runtime.pipelineRuntime.store.workflowRoutesV3({
          hostId: run.workspace.hostId,
          workspaceInstanceId: run.workspace.instanceId,
          runId: run.id,
          runRevision: status.revision
        })
        return {
          contractVersion: 3 as const,
          ...status,
          decisions
        }
      }
      return {
        contractVersion: 3 as const,
        ...(await statusNativeWorkflow(environment(ctx), input.projectId, input.runId))
      }
    }
  })
}
