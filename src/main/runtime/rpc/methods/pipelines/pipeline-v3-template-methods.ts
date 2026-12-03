import {
  prepareWorkflowLaunch,
  resolveWorkflowWorkspace,
  workflowEnvironment,
  type WorkflowRuntimeResolvers
} from './pipeline-v3-workflow-launch'
import { pipelineV3RunStatusMethod } from './pipeline-v3-run-status'
import { defineMethod } from '../../core'
import { assertPipelineV2Project } from './pipeline-v2-template-source'
import { assertPipelineV2Runtime } from './pipeline-v2-scope'
import {
  WorkflowDiscoveryParams,
  WorkflowDraftSaveParams,
  WorkflowPreviewParams,
  WorkflowRunParams
} from '../../../../../shared/rpc-contract/pipeline-v3-template-params'
import { discoverWorkflowAuthor } from '../../../pipelines/v3/workflow-explicit-authoring'
import {
  PIPELINE_JSON_CODEC,
  decodePipelineJson
} from '../../../../../shared/pipelines/v3/canonical-json'
import { assertWorkflowInput } from '../../../../../shared/pipelines/v3/workflow-bindings'
import { NATIVE_WORKFLOW_PROFILE } from '../../../../../shared/pipelines/v3/workflow-compiler'
import type { WorkflowPreviewResult } from '../../../../../shared/pipelines/v3/workflow-preview'
import { pipelineV3TemplateGenerateMethod } from './pipeline-v3-template-generate-method'
import { pipelineV3TemplateReadMethods } from './pipeline-v3-template-read-methods'
import { previewWorkflowStages } from './pipeline-v3-stage-preview'
import {
  WORKFLOW_MIXED_PROFILE,
  WORKFLOW_MIXED_CAPABILITY
} from '../../../../../shared/pipelines/v3/workflow-mixed-profile'
import { installedWorkflowOperationDiscovery } from '../../../pipelines/v3/workflow-operation-host'
import {
  PARALLEL_WORKFLOW_PROFILE,
  GROUPED_WORKFLOW_PROFILE,
  GROUPED_WORKFLOW_CAPABILITY,
  WORKFLOW_COMMAND_CAPABILITY,
  WORKFLOW_COMPOSITION_CAPABILITY,
  WORKFLOW_COMPOSITION_PROFILE,
  WORKFLOW_COMMAND_PROFILE
} from '../../../../../shared/pipelines/v3/workflow-command-profile'
import { supportsWorkspaceCommandHost } from '../../../pipelines/v3/workflow-command-process'

export type { WorkflowRuntimeResolvers } from './pipeline-v3-workflow-launch'

export function pipelineV3TemplateMethods(resolvers: WorkflowRuntimeResolvers) {
  return [
    defineMethod({
      name: 'pipeline.v3.template.discover',
      params: WorkflowDiscoveryParams,
      permission: 'workspace',
      handler: async ({ projectId, expectedRuntimeId, authorAgent, authorModels }, ctx) => {
        assertPipelineV2Runtime(ctx, expectedRuntimeId)
        let operations
        const commands = Boolean(
          projectId && resolvers.operationRuntime && supportsWorkspaceCommandHost()
        )
        const groups = Boolean(projectId && resolvers.operationRuntime && resolvers.parallelRuntime)
        if (projectId) {
          assertPipelineV2Project(ctx, projectId)
          const env = resolvers.operationRuntime?.(ctx)
          if (env) {
            operations = await installedWorkflowOperationDiscovery(projectId, env.readHostConfig())
          }
        }
        return {
          contractVersion: 3 as const,
          schemaVersion: 3 as const,
          codec: PIPELINE_JSON_CODEC,
          compilerProfile: NATIVE_WORKFLOW_PROFILE,
          compilerProfiles: [
            NATIVE_WORKFLOW_PROFILE,
            ...(commands && groups ? [PARALLEL_WORKFLOW_PROFILE] : []),
            ...(groups ? [GROUPED_WORKFLOW_PROFILE] : []),
            ...(commands ? [WORKFLOW_COMMAND_PROFILE, WORKFLOW_COMPOSITION_PROFILE] : []),
            ...(operations?.profiles ?? [])
          ],
          execution: {
            'model.pinnedChat': 1,
            ...(operations?.profiles.some(({ id }) => id === WORKFLOW_MIXED_PROFILE.id)
              ? { [WORKFLOW_MIXED_CAPABILITY]: 1 }
              : {}),
            ...(groups
              ? {
                  'workflow.parallel': 1,
                  [GROUPED_WORKFLOW_CAPABILITY]: 1,
                  [WORKFLOW_COMPOSITION_CAPABILITY]: 1
                }
              : {}),
            ...(commands
              ? {
                  [WORKFLOW_COMMAND_CAPABILITY]: 1,
                  [WORKFLOW_COMPOSITION_CAPABILITY]: 1,
                  'router.typedConditions': 1
                }
              : {}),
            ...(operations ? { 'operation.argv': 1, 'router.typedConditions': 1 } : {})
          },
          ...(authorAgent
            ? {
                author: await discoverWorkflowAuthor(
                  ctx.runtime,
                  authorAgent,
                  projectId ? authorModels : undefined
                )
              }
            : {}),
          host: 'local' as const
        }
      }
    }),
    defineMethod({
      name: 'pipeline.v3.template.save',
      params: WorkflowDraftSaveParams,
      permission: 'workspace',
      handler: async ({ document, ...input }, ctx) => {
        assertPipelineV2Project(ctx, input.projectId, input.expectedRuntimeId)
        return {
          contractVersion: 3 as const,
          codec: PIPELINE_JSON_CODEC,
          ...(await resolvers.templates(ctx).saveDraft({ ...input, jsonText: document.jsonText }))
        }
      }
    }),
    ...pipelineV3TemplateReadMethods(resolvers.templates),
    pipelineV3TemplateGenerateMethod(resolvers),
    defineMethod({
      name: 'pipeline.v3.template.preview',
      params: WorkflowPreviewParams,
      permission: 'workspace',
      handler: async (input, ctx) => {
        assertPipelineV2Project(ctx, input.projectId, input.expectedRuntimeId)
        const workspace =
          input.workspace && (await resolveWorkflowWorkspace(ctx, input.projectId, input.workspace))
        const { envelope, ...preview } = await resolvers.templates(ctx).preview(input)
        const runInput =
          input.inputs &&
          assertWorkflowInput(preview.plan, decodePipelineJson(input.inputs.jsonText))
        const stages = await previewWorkflowStages(
          ctx,
          envelope,
          preview.receipt.compilerProfile,
          workspace,
          runInput,
          resolvers.operationRuntime?.(ctx),
          Boolean(resolvers.parallelRuntime)
        )
        return {
          contractVersion: 3,
          ...preview,
          stages,
          ...(envelope.body.commands && { commands: envelope.body.commands })
        } satisfies WorkflowPreviewResult
      }
    }),
    defineMethod({
      name: 'pipeline.v3.run.start',
      params: WorkflowRunParams,
      permission: 'workspace',
      handler: async (input, ctx) => {
        assertPipelineV2Project(ctx, input.projectId, input.expectedRuntimeId)
        const workspace = await resolveWorkflowWorkspace(ctx, input.projectId, input)
        if (workspace.workflowCreationId) {
          throw new Error('pipeline_workspace_already_bound')
        }
        const launch = await prepareWorkflowLaunch(ctx, resolvers, {
          release: { key: input.key, digest: input.digest },
          inputs: input.inputs,
          projectId: input.projectId,
          expectedRuntimeId: input.expectedRuntimeId
        })
        return launch.start(workspace, input.requestId)
      }
    }),
    pipelineV3RunStatusMethod(resolvers, (ctx) => workflowEnvironment(ctx, resolvers))
  ]
}
