import type { RpcContext } from '../../core'
import type { WorkflowWorkspaceCreateAuthority } from '../../../pipelines/v3/workflow-workspace-admission'
import { denyRpcMethodForCaller } from '../../callers/rpc-caller-scope'
import { assertPipelineV2Project } from './pipeline-v2-template-source'
import { assertWorkspaceCommandOwner } from './pipeline-v3-native-operation'
import { previewWorkflowStages } from './pipeline-v3-stage-preview'
import type { WorkflowTemplatePort } from '../../../pipelines/v3/workflow-template-port'
import type {
  WorkflowEngineEnvironment,
  WorkflowRunWorkspace
} from '../../../pipelines/v3/workflow-native-run-binding'
import type { WorkflowOperationEnvironment } from '../../../pipelines/v3/workflow-operation-runtime'
import type { workflowParallelRuntime } from '../../../pipelines/v3/workflow-parallel-runtime'
import { startWorkflowComposition } from '../../../pipelines/v3/workflow-composition-admission'
import { startWorkflowParallel } from '../../../pipelines/v3/workflow-parallel-admission'
import { startWorkflowOperation } from '../../../pipelines/v3/workflow-operation-admission'
import { startWorkflowModel } from '../../../pipelines/v3/workflow-model-runtime'
import { pipelineV2LaunchEnvironment } from '../../../pipelines/v2/pipeline-v2-native-launch'
import { decodePipelineJson } from '../../../../../shared/pipelines/v3/canonical-json'
import {
  assertWorkflowInput,
  bindWorkflowValues
} from '../../../../../shared/pipelines/v3/workflow-bindings'
import { NATIVE_WORKFLOW_PROFILE } from '../../../../../shared/pipelines/v3/workflow-native-profile'
import { isWorkflowParallelStage } from '../../../../../shared/pipelines/v3/workflow-parallel-validation'
import { isWorkflowMixedProfile } from '../../../../../shared/pipelines/v3/workflow-mixed-profile'
import {
  isWorkflowCommandProfile,
  isWorkflowCompositionProfile,
  isWorkflowGroupedProfile,
  WORKFLOW_COMPOSITION_CAPABILITY
} from '../../../../../shared/pipelines/v3/workflow-command-profile'
import {
  WorkflowContractUnsupported,
  type WorkflowEnvelope
} from '../../../../../shared/pipelines/v3/workflow-contract'
import type { WorkflowWorkspaceStart } from '../../../../../shared/pipelines/pipeline-contracts'
import type { WorkflowRunPin } from '../../../../../shared/pipelines/v3/workflow-preview'
export type WorkflowRuntimeResolvers = {
  templates: (ctx: RpcContext) => WorkflowTemplatePort
  operationRuntime?: (ctx: RpcContext) => WorkflowOperationEnvironment
  parallelRuntime?: (ctx: RpcContext) => ReturnType<typeof workflowParallelRuntime>
}

export async function resolveWorkflowWorkspace(
  ctx: RpcContext,
  projectId: string,
  selection: { workspaceId: string; workspaceInstanceId: string }
) {
  const workspace = await ctx.runtime.showManagedWorktree(`id:${selection.workspaceId}`, 'local')
  if (
    !workspace ||
    !workspace.instanceId ||
    workspace.instanceId !== selection.workspaceInstanceId ||
    workspace.repoId !== projectId ||
    workspace.isArchived ||
    (workspace.hostId && workspace.hostId !== 'local')
  ) {
    throw new Error('pipeline_workspace_instance_changed')
  }
  return { ...workspace, instanceId: workspace.instanceId }
}

export function workflowEnvironment(
  ctx: RpcContext,
  resolvers: WorkflowRuntimeResolvers
): WorkflowEngineEnvironment {
  const service = ctx.runtime.pipelineRuntime
  return {
    templates: resolvers.templates(ctx),
    store: service.store,
    sourceRevision: service.v2Ports.sourceRevision,
    assertWorkspace: (workspace) => service.assertWorkspace(workspace),
    wake: () => service.wake()
  }
}

export const nativeWorkflowResolvers: WorkflowRuntimeResolvers = {
  templates: ({ runtime }) => runtime.pipelineRuntime.store.templatesV3,
  operationRuntime: ({ runtime }) => runtime.pipelineRuntime.workflowOperationsV3,
  parallelRuntime: ({ runtime }) => runtime.pipelineRuntime.workflowParallelV3
}

export function workflowWorkspaceCreateAuthority(
  ctx: RpcContext
): WorkflowWorkspaceCreateAuthority {
  return (input, projectId) => {
    if (ctx.plugin) {
      throw new Error('permission_denied')
    }
    return prepareWorkflowLaunch(ctx, nativeWorkflowResolvers, { ...input, projectId })
  }
}

function assertWorkflowLaunchCaller(ctx: RpcContext, envelope: WorkflowEnvelope): void {
  if (
    ctx.callerScope &&
    denyRpcMethodForCaller(ctx.callerScope, 'pipeline.v3.run.start', 'workspace')
  ) {
    throw new Error('permission_denied')
  }
  if (isWorkflowCommandProfile(envelope.body.pins)) {
    assertWorkspaceCommandOwner(ctx)
  } else {
    ctx.assertCurrentAuthorization?.()
  }
}

async function assertWorkflowCreateReadiness(
  ctx: RpcContext,
  resolvers: WorkflowRuntimeResolvers,
  envelope: WorkflowEnvelope
): Promise<void> {
  const stages = await previewWorkflowStages(
    ctx,
    envelope,
    NATIVE_WORKFLOW_PROFILE.id,
    undefined,
    undefined,
    resolvers.operationRuntime?.(ctx),
    Boolean(resolvers.parallelRuntime),
    true
  )
  const unavailable = stages.find(({ state }) => state === 'unavailable')
  if (unavailable?.state === 'unavailable') {
    throw new Error(`${unavailable.reason} (${unavailable.stageId})`)
  }
}

export async function workflowCreateReadiness(ctx: RpcContext, envelope: WorkflowEnvelope) {
  try {
    assertWorkflowLaunchCaller(ctx, envelope)
    await assertWorkflowCreateReadiness(ctx, nativeWorkflowResolvers, envelope)
    return { available: true as const }
  } catch (error) {
    return {
      available: false as const,
      reason: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function prepareWorkflowLaunch(
  ctx: RpcContext,
  resolvers: WorkflowRuntimeResolvers,
  input: {
    release: WorkflowRunPin
    projectId: string
    expectedRuntimeId?: string
    inputs: WorkflowWorkspaceStart['inputs']
  }
) {
  assertPipelineV2Project(ctx, input.projectId, input.expectedRuntimeId)
  const pin = input.release
  if (pin.key.projectId !== input.projectId) {
    throw new Error('pipeline_template_project_mismatch')
  }
  const envelope = await resolvers.templates(ctx).resolve(pin)
  assertWorkflowLaunchCaller(ctx, envelope)
  const { plan } = envelope.body
  const values = assertWorkflowInput(plan, decodePipelineJson(input.inputs.jsonText))
  return {
    assertCaller: () => assertWorkflowLaunchCaller(ctx, envelope),
    async preflight() {
      const entry = plan.stages.find(({ id }) => id === plan.entryStageId)
      if (entry) {
        bindWorkflowValues(plan, entry.inputs, entry.inputSchema, values)
      }
      await assertWorkflowCreateReadiness(ctx, resolvers, envelope)
    },
    start: (workspace: WorkflowRunWorkspace, requestId: string) =>
      startPinnedWorkflow(
        ctx,
        resolvers,
        envelope,
        { pin, jsonText: input.inputs.jsonText, requestId },
        workspace
      )
  }
}

async function startPinnedWorkflow(
  ctx: RpcContext,
  resolvers: WorkflowRuntimeResolvers,
  envelope: WorkflowEnvelope,
  request: { pin: WorkflowRunPin; jsonText: string; requestId: string },
  workspace: WorkflowRunWorkspace
) {
  const command = isWorkflowCommandProfile(envelope.body.pins)
  assertWorkflowLaunchCaller(ctx, envelope)
  if (isWorkflowCompositionProfile(envelope.body.pins)) {
    const env = resolvers.operationRuntime?.(ctx)
    if (!env || (isWorkflowGroupedProfile(envelope.body.pins) && !resolvers.parallelRuntime)) {
      throw new WorkflowContractUnsupported(`${WORKFLOW_COMPOSITION_CAPABILITY}@1`, 'admission')
    }
    return {
      contractVersion: 3 as const,
      ...(await startWorkflowComposition(
        env,
        () => pipelineV2LaunchEnvironment(ctx.runtime, { waitForCompleteCatalog: true }),
        request,
        workspace
      ))
    }
  }
  const entry = envelope.body.plan.stages.find(({ id }) => id === envelope.body.plan.entryStageId)
  if (entry && isWorkflowParallelStage(entry)) {
    if (!resolvers.parallelRuntime) {
      throw new WorkflowContractUnsupported('workflow.parallel@1', 'admission')
    }
    return {
      contractVersion: 3 as const,
      ...(await startWorkflowParallel(workflowEnvironment(ctx, resolvers), request, workspace))
    }
  }
  if (entry?.kind === 'operation') {
    const env = resolvers.operationRuntime?.(ctx)
    if (!env) {
      throw new WorkflowContractUnsupported('operation.argv@1', 'admission')
    }
    return {
      contractVersion: 3 as const,
      ...(await startWorkflowOperation(
        env,
        request,
        workspace,
        command ? () => assertWorkspaceCommandOwner(ctx) : undefined
      ))
    }
  }
  if (entry?.kind !== 'model') {
    throw new WorkflowContractUnsupported('model.pinnedChat@1', 'admission')
  }
  return {
    contractVersion: 3 as const,
    ...(await startWorkflowModel(
      workflowEnvironment(ctx, resolvers),
      () => pipelineV2LaunchEnvironment(ctx.runtime, { waitForCompleteCatalog: true }),
      request,
      workspace,
      command || isWorkflowMixedProfile(envelope.body.pins)
        ? resolvers.operationRuntime?.(ctx)?.readHostConfig
        : undefined
    ))
  }
}
