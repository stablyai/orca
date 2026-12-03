import { defineMethod, type RpcContext } from '../../core'
import type { WorkflowTemplatePort } from '../../../pipelines/v3/workflow-template-port'
import { assertPipelineV2Project } from './pipeline-v2-template-source'
import { PIPELINE_JSON_CODEC } from '../../../../../shared/pipelines/v3/canonical-json'
import { workflowCreateReadiness } from './pipeline-v3-workflow-launch'
import {
  WorkflowDraftListParams,
  WorkflowDraftLoadParams,
  WorkflowReleaseListParams,
  WorkflowReleaseReadParams
} from '../../../../../shared/rpc-contract/pipeline-v3-template-params'

export function pipelineV3TemplateReadMethods(
  templates: (ctx: RpcContext) => WorkflowTemplatePort
) {
  return [
    defineMethod({
      name: 'pipeline.v3.template.listDrafts',
      params: WorkflowDraftListParams,
      permission: 'workspace',
      handler: async ({ projectId, expectedRuntimeId, after }, ctx) => {
        assertPipelineV2Project(ctx, projectId, expectedRuntimeId)
        return {
          contractVersion: 3 as const,
          ...(await templates(ctx).listDrafts(projectId, after))
        }
      }
    }),
    defineMethod({
      name: 'pipeline.v3.template.listReleases',
      params: WorkflowReleaseListParams,
      permission: 'workspace',
      handler: async ({ projectId, expectedRuntimeId, after }, ctx) => {
        assertPipelineV2Project(ctx, projectId, expectedRuntimeId)
        return {
          contractVersion: 3 as const,
          ...(await templates(ctx).listReleases(projectId, after))
        }
      }
    }),
    defineMethod({
      name: 'pipeline.v3.template.release',
      params: WorkflowReleaseReadParams,
      permission: 'workspace',
      handler: async ({ projectId, expectedRuntimeId, key, digest, forWorkspaceCreate }, ctx) => {
        assertPipelineV2Project(ctx, projectId, expectedRuntimeId)
        if (key.projectId !== projectId) {
          throw new Error('pipeline_template_project_mismatch')
        }
        const envelope = await templates(ctx).resolve({ key, digest })
        const { body } = envelope
        return {
          contractVersion: 3 as const,
          key,
          digest,
          plan: body.plan,
          pins: body.pins,
          ...(forWorkspaceCreate && {
            workspaceCreate: await workflowCreateReadiness(ctx, envelope)
          }),
          ...(body.commands && { commands: body.commands })
        }
      }
    }),
    defineMethod({
      name: 'pipeline.v3.template.load',
      params: WorkflowDraftLoadParams,
      permission: 'workspace',
      handler: async (input, ctx) => {
        assertPipelineV2Project(ctx, input.projectId, input.expectedRuntimeId)
        return {
          contractVersion: 3 as const,
          codec: PIPELINE_JSON_CODEC,
          ...(await templates(ctx).loadDraft(input.projectId, input.draftId))
        }
      }
    })
  ]
}
