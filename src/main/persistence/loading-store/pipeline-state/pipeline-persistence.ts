import type { SavedPipeline } from '../../../../shared/pipelines/pipeline-schema'
import type { StoreRuntimeState } from '../store-runtime-state'

export class PipelinePersistence {
  constructor(private readonly runtime: Pick<StoreRuntimeState, 'state'>) {}

  listSavedPipelines(): readonly SavedPipeline[] {
    const saved = this.runtime.state.pipelines
    return Array.isArray(saved) ? saved : []
  }
}
