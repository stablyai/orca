import { defineMethod, InvalidArgumentError } from '../../core'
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
    permission: 'workspace',
    share: 'not-shared',
    params: PipelineList,
    handler: async ({ repo }, { runtime, requestId }) => {
      const catalog = summarizePipelineCatalog(await runtime.listPipelines(repo))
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
    permission: 'workspace',
    share: 'not-shared',
    params: PipelineShow,
    handler: async ({ repo, id }, { runtime }) => {
      const catalog = await runtime.listPipelines(repo)
      const pipeline = catalog.pipelines.find((entry) => entry.id === id)
      if (!pipeline) {
        throw new InvalidArgumentError(`Pipeline not found: ${id}`)
      }
      return { pipeline, warnings: catalog.warnings }
    }
  }),
  defineMethod({
    name: 'pipelines.validate',
    permission: 'workspace',
    share: 'not-shared',
    params: PipelineValidate,
    handler: async ({ content }) => {
      const { validatePipeline } = await import('../../../../../shared/pipelines/validate-pipeline')
      return validatePipeline(content)
    }
  })
]
