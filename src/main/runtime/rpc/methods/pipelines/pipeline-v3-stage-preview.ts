import { bindWorkflowValues } from '../../../../../shared/pipelines/v3/workflow-bindings'
import type { PipelineJsonObject } from '../../../../../shared/pipelines/v3/canonical-json'
import {
  NATIVE_WORKFLOW_PROFILE,
  nativeWorkflowModelStage
} from '../../../../../shared/pipelines/v3/workflow-native-profile'
import { isWorkflowMixedProfile } from '../../../../../shared/pipelines/v3/workflow-mixed-profile'
import type { WorkflowEnvelope } from '../../../../../shared/pipelines/v3/workflow-contract'
import type { Worktree } from '../../../../../shared/worktree/types'
import { resolveWorkflowModelExecutor } from '../../../pipelines/v3/workflow-model-runtime'
import { pipelineV2LaunchEnvironment } from '../../../pipelines/v2/pipeline-v2-native-launch'
import { resolveWorkflowOperationTarget } from '../../../pipelines/v3/workflow-operation-admission'
import { workflowOperationHost } from '../../../pipelines/v3/workflow-operation-host'
import type { WorkflowOperationEnvironment } from '../../../pipelines/v3/workflow-operation-runtime'
import type { RpcContext } from '../../core'
import {
  isWorkflowCommandProfile,
  isWorkflowGroupedProfile,
  isWorkflowParallelCommandProfile,
  isWorkflowCompositionProfile
} from '../../../../../shared/pipelines/v3/workflow-command-profile'
import {
  previewWorkspaceCommand,
  supportsWorkspaceCommandHost,
  workspaceCommandTarget
} from '../../../pipelines/v3/workflow-command-process'
import { workflowCommandError } from '../../../pipelines/v3/workflow-command-execution'

export async function previewWorkflowStages(
  ctx: RpcContext,
  envelope: WorkflowEnvelope,
  compilerProfile: string,
  workspace: (Worktree & { instanceId: string }) | undefined,
  runInput: PipelineJsonObject | undefined,
  operations: WorkflowOperationEnvironment | undefined,
  parallel: boolean,
  creatingWorkspace = false
) {
  const { key, plan, pins } = envelope.body
  const project = ctx.runtime.requireStore().getRepo(key.projectId)!
  const target = workspace ? `local · ${workspace.path}` : 'local · run workspace'
  const mixed = isWorkflowMixedProfile(pins)
  const commandProfile = isWorkflowCommandProfile(pins)
  const grouped = isWorkflowGroupedProfile(pins)
  return Promise.all(
    plan.stages.map(async (stage) => {
      const base = { stageId: stage.id, target }
      if (stage.kind === 'operation') {
        const stageTarget = `${target} · ${stage.target.namespace}`
        const command = envelope.body.commands?.[stage.id]
        if (command) {
          const executor = command.definition.program.path
          try {
            if (!operations) {
              throw new Error('pipeline_command_host_unsupported')
            }
            await previewWorkspaceCommand(
              command.definition,
              isWorkflowParallelCommandProfile(pins) ? undefined : workspace?.path
            )
            const targetPin =
              workspace &&
              !isWorkflowParallelCommandProfile(pins) &&
              (await workspaceCommandTarget({
                id: workspace.id,
                instanceId: workspace.instanceId,
                path: workspace.path,
                hostId: 'local',
                projectId: key.projectId
              }))
            return {
              ...base,
              state: 'available' as const,
              executor,
              ...(targetPin && { targetPin })
            }
          } catch (error) {
            return {
              ...base,
              state: 'unavailable' as const,
              executor,
              reason: workflowCommandError(error, 'pipeline_command_target_unavailable')
            }
          }
        }
        if (operations) {
          try {
            const operation = workflowOperationHost(operations.readHostConfig()).resolve(
              key.projectId,
              pins.operations[stage.id],
              'preview'
            )
            const { intent, id } = operation.manifest.body
            const selection = {
              ...base,
              state: 'available' as const,
              target: stageTarget,
              executor: id
            }
            if (!workspace || !runInput || stage.id !== plan.entryStageId) {
              return selection
            }
            const bound = bindWorkflowValues(plan, stage.inputs, stage.inputSchema, runInput)
            const targetPin = await resolveWorkflowOperationTarget(
              operations.resources,
              {
                id: workspace.id,
                instanceId: workspace.instanceId,
                path: workspace.path,
                hostId: 'local',
                projectId: key.projectId
              },
              stage.target,
              bound.values[intent.instanceKeyFromInput],
              intent.kind
            )
            return { ...selection, targetPin }
          } catch {
            // Preflight is advisory. Admission revalidates the exact target pin and grant.
          }
        }
        return {
          ...base,
          state: 'unavailable' as const,
          target: stageTarget,
          reason: 'pipeline_operation_target_unavailable'
        }
      }
      if (stage.kind === 'model') {
        const launch = pipelineV2LaunchEnvironment(ctx.runtime, {
          waitForCompleteCatalog: creatingWorkspace || isWorkflowCompositionProfile(pins)
        })
        if (creatingWorkspace) {
          launch.chatSupport = (agent) =>
            ctx.runtime.getStructuredAgentSessionCreateSupport(
              { repo: `id:${key.projectId}` },
              agent,
              { requireInstalledChatProgram: true }
            )
        }
        try {
          const effective = await resolveWorkflowModelExecutor(
            launch,
            stage,
            workspace ?? { id: `${project.id}::${project.path}`, path: project.path }
          )
          const executor = `${effective.agent} · ${effective.model} · ${effective.permissionMode}`
          return ((mixed || grouped || (commandProfile && supportsWorkspaceCommandHost())) &&
            operations) ||
            (compilerProfile === NATIVE_WORKFLOW_PROFILE.id &&
              nativeWorkflowModelStage(plan)?.id === stage.id)
            ? { ...base, state: 'available' as const, executor }
            : {
                ...base,
                state: 'unavailable' as const,
                executor,
                reason: 'pipeline_model_execution_unavailable'
              }
        } catch (error) {
          return {
            ...base,
            state: 'unavailable' as const,
            executor: stage.executor.agent,
            reason:
              creatingWorkspace && error instanceof Error
                ? error.message
                : 'pipeline_model_unavailable'
          }
        }
      }
      if (
        parallel &&
        operations &&
        (grouped ||
          (supportsWorkspaceCommandHost() && commandProfile && stage.id === plan.entryStageId))
      ) {
        return {
          ...base,
          state: 'available' as const,
          executor: grouped ? 'Workflow branches' : 'Workspace Commands'
        }
      }
      return {
        ...base,
        state: 'unavailable' as const,
        reason: 'pipeline_parallel_native_execution_unavailable'
      }
    })
  )
}
