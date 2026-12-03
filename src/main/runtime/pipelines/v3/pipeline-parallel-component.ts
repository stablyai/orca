import type Database from '../../../sqlite/sync-database'
import { encodePipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import type { RuntimeClientEvent } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { PipelineV2Run } from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import { publishPipelineV2Change } from '../v2/pipeline-v2-events'
import { PipelineParallelJournal } from './pipeline-parallel-journal'
export { readParallelVisit } from './pipeline-parallel-journal'

export function openParallelJournal(
  db: Database.Database,
  readRun: (id: string) => PipelineV2Run,
  publish?: (event: RuntimeClientEvent) => void
) {
  return new PipelineParallelJournal(db, encodePipelineJson, readRun, (id) =>
    publishPipelineV2Change(publish, readRun(id))
  )
}
