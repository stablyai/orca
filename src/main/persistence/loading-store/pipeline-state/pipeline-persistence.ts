import type { SavedPipeline } from '../../../../shared/pipelines/pipeline-schema'
import type { StoreRuntimeState } from '../store-runtime-state'

const pipelineState = Symbol('PipelinePersistence')

export class PipelinePersistence {
  readonly [pipelineState]: Pick<StoreRuntimeState, 'state'>

  constructor(runtime: Pick<StoreRuntimeState, 'state'>) {
    this[pipelineState] = runtime
  }

  listSavedPipelines(): readonly SavedPipeline[] {
    const saved = this[pipelineState].state.pipelines
    return Array.isArray(saved) ? saved : []
  }
}
