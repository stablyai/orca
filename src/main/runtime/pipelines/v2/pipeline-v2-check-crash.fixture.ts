import { PipelineV2Mutation } from '../../../../shared/pipelines/v2/pipeline-v2-mutations'
import { pipelineSourceRevision, pipelineReviewCommit } from '../pipeline-evidence'
import { PipelineStore } from '../pipeline-store'
import type { PipelineV2CheckEffect } from './pipeline-v2-check-effect'
import { runPipelineV2Checks } from './pipeline-v2-check-runner'
import { advancePipelineV2 } from './pipeline-v2-execution'

const [, , file, boundary] = process.argv

class CrashStore extends PipelineStore {
  override settleCheckEffectV2(effect: PipelineV2CheckEffect): void {
    super.settleCheckEffectV2(effect)
    if (boundary === 'effect') {
      process.exit(73)
    }
  }

  override commandV2(...args: Parameters<PipelineStore['commandV2']>) {
    const run = super.commandV2(...args)
    if (boundary === 'candidate' && PipelineV2Mutation.parse(args[1]).command.kind === 'submit') {
      process.exit(73)
    }
    return run
  }
}

const unavailable = async () => {
  throw new Error('A process check cannot launch or settle a native worker')
}

void advancePipelineV2(
  new CrashStore(file),
  {
    sourceRevision: pipelineSourceRevision,
    reviewCommit: pipelineReviewCommit,
    checks: runPipelineV2Checks,
    settlement: unavailable,
    startInvocation: unavailable
  },
  'run-1'
)
