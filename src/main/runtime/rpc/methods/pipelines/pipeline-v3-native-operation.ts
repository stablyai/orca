import type { OperationScope } from '../../../../../shared/pipelines/v3/pipeline-operation-receipts'
import type { RpcContext } from '../../core'
import { isWorkflowParallelRun } from '../../../pipelines/v3/workflow-native-run-binding'
import { assertPipelineV2Project } from './pipeline-v2-template-source'
import type { PipelineOperationRpcPort } from './pipeline-v3-operation-methods'
import { installedWorkflowOperationDiscovery } from '../../../pipelines/v3/workflow-operation-host'
import { workflowEffectId } from '../../../pipelines/v3/workflow-operation-decision'
import { isWorkflowCompositionRun } from '../../../../../shared/pipelines/v3/workflow-command-profile'
import { isWorkflowOperationRun } from '../../../pipelines/v3/workflow-operation-plan'
import {
  legacyOperationReconcileReply,
  scopedOperationReceipt,
  workflowOperationReconcileRequestId
} from '../../../pipelines/v3/workflow-operation-reconcile-history'
import {
  workflowOperationDispatch,
  type WorkflowOperationEnvironment
} from '../../../pipelines/v3/workflow-operation-runtime'

export function assertWorkspaceCommandOwner(ctx: RpcContext) {
  if (ctx.callerScope && ctx.callerScope.kind !== 'owner') {
    throw new Error('permission_denied')
  }
  ctx.assertCurrentAuthorization?.()
}

export function nativeWorkflowOperationRpcPort(
  ctx: RpcContext,
  env: WorkflowOperationEnvironment
): PipelineOperationRpcPort {
  const service = ctx.runtime.pipelineRuntime
  const scopedRun = async (scope: OperationScope) => {
    assertPipelineV2Project(ctx, scope.projectId)
    const run = await env.store.getV2(scope.runId)
    if (
      (!isWorkflowOperationRun(run) && !isWorkflowCompositionRun(run.id)) ||
      run.workspace.hostId !== scope.hostId ||
      run.workspace.projectId !== scope.projectId ||
      run.workspace.instanceId !== scope.workspaceInstanceId ||
      scope.effectId !== workflowEffectId(scope.invocationId) ||
      !run.invocations.some(({ id }) => id === scope.invocationId)
    ) {
      throw new Error('pipeline_not_found')
    }
    await env.assertWorkspace(run.workspace)
    return run
  }
  return {
    list: async ({ hostId, projectId }) => {
      assertPipelineV2Project(ctx, projectId)
      return hostId === 'local'
        ? ((await installedWorkflowOperationDiscovery(projectId, env.readHostConfig()))
            ?.manifests ?? [])
        : []
    },
    receipt: async (scope) => {
      if (
        isWorkflowParallelRun(scope.runId) ||
        (isWorkflowCompositionRun(scope.runId) && scope.invocationId.startsWith('branch:'))
      ) {
        assertPipelineV2Project(ctx, scope.projectId)
        return service.workflowParallelV3.receipt(scope)
      }
      await scopedRun(scope)
      return scopedOperationReceipt(scope, await env.operations.read(scope.effectId))
    },
    reconcile: (scope) =>
      service.controller.withInvocationLock(scope.runId, async () => {
        const run = await scopedRun(scope)
        const journal = service.store.operationsV3
        const prior = await journal.reconcileReply(scope)
        if (prior !== undefined) {
          return prior ?? undefined
        }
        const requestId = workflowOperationReconcileRequestId(scope)
        const legacy = await service.store.receiptV2(run.id, requestId)
        if (legacy) {
          return legacyOperationReconcileReply(scope, legacy, await journal.read(scope.effectId))
        }
        if (
          run.revision !== scope.expectedRunRevision ||
          run.activeInvocationId !== scope.invocationId
        ) {
          throw new Error('pipeline_revision_conflict')
        }
        if (!isWorkflowOperationRun(run)) {
          throw new Error('pipeline_invocation_conflict')
        }
        const dispatch = workflowOperationDispatch({
          ...env,
          settle: async (input) =>
            service.store.settleWorkflowOperation({ ...input, reconcile: scope })
        })
        await dispatch(run, 'restore', requestId)
        const reply = await journal.recordReconcileReply(scope)
        env.wake()
        return reply ?? undefined
      })
  }
}
