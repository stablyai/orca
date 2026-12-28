import { defineMethod, InvalidArgumentError, notShared } from '../../core'
import { listRuntimePipelines } from '../../../pipelines/runtime-pipeline-catalog'
import { summarizePipelineCatalog } from '../../../../../shared/pipelines/pipeline-catalog'
import {
  remoteRpcContentBudget,
  remoteRpcResultExceedsContentBudget
} from '../../../../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import {
  PipelineList,
  PipelineShow,
  PipelineValidate
} from '../../../../../shared/rpc-contract/pipelines/pipeline-params'

export const PIPELINE_METHODS = [
  defineMethod({
    name: 'pipelines.list',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: PipelineList,
    handler: async ({ repo }, { runtime, requestId }) => {
      const catalog = summarizePipelineCatalog(await listRuntimePipelines(runtime, repo))
      if (remoteRpcResultExceedsContentBudget(catalog, remoteRpcContentBudget(requestId ?? ''))) {
        throw new InvalidArgumentError(
          'Pipeline catalog exceeds the RPC reply budget; reduce the number or size of definitions.'
        )
      }
      return catalog
    }
  }),
  defineMethod({
    name: 'pipelines.show',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: PipelineShow,
    handler: async ({ repo, id }, { runtime }) => {
      const catalog = await listRuntimePipelines(runtime, repo)
      const pipeline = catalog.pipelines.find((entry) => entry.id === id)
      if (!pipeline) {
        throw new InvalidArgumentError(`Pipeline not found: ${id}`)
      }
      return { pipeline, warnings: catalog.warnings }
    }
  }),
  defineMethod({
    name: 'pipelines.validate',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: PipelineValidate,
    handler: async ({ content }) => {
      const { validatePipeline } = await import('../../../../../shared/pipelines/validate-pipeline')
      return validatePipeline(content)
    }
  })
]
