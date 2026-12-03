import { WorkflowGenerateParams } from '../../../../../shared/rpc-contract/pipeline-v3-template-params'
import { authorWorkflowDraft } from '../../../pipelines/v3/workflow-explicit-authoring'
import { defineMethod } from '../../core'
import { assertPipelineV2Project } from './pipeline-v2-template-source'
import type { WorkflowRuntimeResolvers } from './pipeline-v3-template-methods'

export function pipelineV3TemplateGenerateMethod(
  resolvers: Pick<WorkflowRuntimeResolvers, 'operationRuntime' | 'parallelRuntime' | 'templates'>
) {
  return defineMethod({
    name: 'pipeline.v3.template.generate',
    params: WorkflowGenerateParams,
    permission: 'workspace',
    handler: async (input, ctx) => {
      assertPipelineV2Project(ctx, input.projectId, input.expectedRuntimeId)
      const operations = resolvers.operationRuntime?.(ctx)
      return authorWorkflowDraft(
        ctx.runtime,
        input,
        {
          readOperationConfig: operations && (() => operations.readHostConfig()),
          templates: operations && resolvers.templates(ctx),
          parallel: Boolean(resolvers.parallelRuntime)
        },
        ctx.signal
      )
    }
  })
}
