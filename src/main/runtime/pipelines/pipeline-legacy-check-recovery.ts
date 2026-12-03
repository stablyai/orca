import type { PipelineRun } from '../../../shared/pipelines/pipeline-contracts'
import type { PipelineStorePort } from './pipeline-store-port'

export async function restoreLegacyPipelineCheck(
  store: Pick<PipelineStorePort, 'command' | 'completedCheckEffect'>,
  run: PipelineRun
) {
  if (run.active?.sessionId !== 'runtime-checks') {
    return
  }
  if (await store.completedCheckEffect(run.active.dispatchId)) {
    await store.command(run.id, {
      requestId: `interrupted-check:${run.id}:${run.revision}`,
      expectedRevision: run.revision,
      command: { kind: 'interrupted', dispatchId: run.active.dispatchId }
    })
  } else if (run.state !== 'reconciliation_required') {
    await store.command(run.id, {
      requestId: `unknown-check:${run.id}:${run.revision}`,
      expectedRevision: run.revision,
      command: {
        kind: 'uncertain',
        reason: 'Check process outcome unknown after restart; inspect processes before recovery'
      }
    })
  }
}
