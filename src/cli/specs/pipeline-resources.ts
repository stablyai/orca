import { LOCAL_COMMAND_FLAGS } from '../arguments/args'
import type { HandlerGroup } from '../dispatch/handler-group-manifest'
import type { CommandSpec } from '../discovery/command-spec'

export const PIPELINE_RESOURCE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['pipeline', 'resource', 'preview'],
    summary: 'Resolve a workflow resource without acquiring a claim',
    usage: 'orca pipeline resource preview --api-version 3 --input-file <target.json|-> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'api-version', 'input-file', 'input-json']
  }
]

export const PIPELINE_RESOURCE_HANDLER_GROUP: HandlerGroup = {
  name: 'pipeline-v3-resources',
  keys: ['pipeline resource preview'],
  load: async () => {
    const [{ pipelineV3ResourceHandlers }, { readPipelineText }, { PIPELINE_JSON_MAX_BYTES }] =
      await Promise.all([
        import('../pipelines/pipeline-v3-resources.js'),
        import('../pipelines/pipeline-input-json.js'),
        import('../../shared/pipelines/v3/canonical-json.js')
      ])
    return pipelineV3ResourceHandlers((ctx) =>
      readPipelineText(ctx, PIPELINE_JSON_MAX_BYTES, true, true)
    )
  }
}
