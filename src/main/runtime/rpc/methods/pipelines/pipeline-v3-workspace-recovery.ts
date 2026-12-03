import { defineMethod } from '../../core'
import { denyRpcMethodForCaller } from '../../callers/rpc-caller-scope'
import { WorkflowWorkspaceRecoveryParams } from '../../../../../shared/rpc-contract/pipeline-v3-template-params'
import { recoverWorkflowWorkspace } from '../../../pipelines/v3/workflow-workspace-creation'
import { assertPipelineV2Project } from './pipeline-v2-template-source'
import { assertWorkspaceCommandOwner } from './pipeline-v3-native-operation'
import {
  resolveWorkflowWorkspace,
  workflowWorkspaceCreateAuthority
} from './pipeline-v3-workflow-launch'

export const pipelineV3WorkspaceRecovery = defineMethod({
  name: 'pipeline.v3.workspace.recover',
  params: WorkflowWorkspaceRecoveryParams,
  permission: 'workspace',
  handler: async (input, ctx) => {
    const { runtime, callerScope } = ctx
    if (
      ctx.plugin ||
      (callerScope && denyRpcMethodForCaller(callerScope, 'pipeline.v3.run.start', 'workspace'))
    ) {
      throw new Error('permission_denied')
    }
    if (input.setupConfirmed) {
      assertWorkspaceCommandOwner(ctx)
    }
    assertPipelineV2Project(ctx, input.projectId, input.expectedRuntimeId)
    const repo = await runtime.showRepo(`id:${input.projectId}`)
    const worktree = await resolveWorkflowWorkspace(ctx, input.projectId, input)
    return recoverWorkflowWorkspace(
      runtime,
      repo,
      worktree,
      input,
      workflowWorkspaceCreateAuthority(ctx)
    )
  }
})
