import type { PipelineV2Run } from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import { runPipelineChecks } from '../pipeline-evidence'
import { pipelineV2CheckCategory, type PipelineV2CheckExecution } from './pipeline-v2-check-effect'

export async function runPipelineV2Checks(
  run: Pick<PipelineV2Run, 'workspace' | 'checkSnapshot'>,
  ids: string[]
): Promise<PipelineV2CheckExecution> {
  const { body, results, processEffect, stopped } = await runPipelineChecks(
    { workspace: run.workspace, profile: { checks: ids } },
    run.checkSnapshot,
    { proveTermination: true }
  )
  return {
    category:
      processEffect.process === 'terminated' && !stopped
        ? pipelineV2CheckCategory(ids, results)
        : 'unknown',
    ...processEffect,
    results,
    body
  }
}
