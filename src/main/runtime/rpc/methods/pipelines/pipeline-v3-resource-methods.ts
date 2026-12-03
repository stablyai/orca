import { defineMethod, type RpcContext } from '../../core'
import {
  PipelineV3ResourcePreviewEnvelope,
  PipelineV3ResourcePreviewParams
} from '../../../../../shared/rpc-contract/pipeline-v3-resource-params'
import { pipelineResourceWorkspaceLookup } from '../../../pipelines/v3/pipeline-resource-workspaces'
import type { PipelineResourceService } from '../../../pipelines/v3/pipeline-resource-service'

export function pipelineV3ResourceMethods(
  decodeCanonicalJson: (input: string) => unknown,
  service: (ctx: RpcContext) => PipelineResourceService
) {
  return [
    defineMethod({
      name: 'pipeline.v3.resource.preview',
      permission: 'host-admin',
      params: PipelineV3ResourcePreviewEnvelope,
      handler: async (envelope, ctx) => {
        const input = PipelineV3ResourcePreviewParams.parse(decodeCanonicalJson(envelope.jsonText))
        if (input.expectedRuntimeId && input.expectedRuntimeId !== ctx.runtime.getRuntimeId()) {
          throw new Error('pipeline_runtime_identity_changed')
        }
        const workspace = await pipelineResourceWorkspaceLookup(ctx.runtime)(input.workspaceId)
        if (
          !workspace ||
          workspace.projectId !== input.projectId ||
          workspace.instanceId !== input.expectedInstanceId
        ) {
          throw new Error('pipeline_workspace_instance_changed')
        }
        return service(ctx).preview(workspace, input.selector, input.access, input.key)
      }
    })
  ]
}
