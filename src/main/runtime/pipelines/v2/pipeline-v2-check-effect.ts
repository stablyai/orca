import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import * as z from 'zod'
import type { PipelineCheckResult } from '../../../../shared/pipelines/pipeline-stage-evidence'
import { PipelineCheckOutcome } from '../../../../shared/pipelines/v2/pipeline-v2-results'
import type {
  PipelineV2Invocation,
  PipelineV2Run,
  PipelineV2Submission
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import {
  pipelineV2Digest,
  pipelineV2Id,
  pipelineV2Revision,
  pipelineV2Source
} from '../../../../shared/pipelines/v2/pipeline-v2-values'

const TerminatedCheck = lazyZodSchema(() =>
  z.strictObject({
    process: z.literal('terminated'),
    terminationProof: z.enum(['posix_group_gone', 'windows_tree_stopped', 'windows_job_empty'])
  })
)
const IncompleteCheck = lazyZodSchema(() =>
  z.strictObject({
    process: z.enum(['unknown', 'not_started']),
    terminationProof: z.never().optional()
  })
)
export type PipelineV2CheckProcess = z.infer<typeof TerminatedCheck | typeof IncompleteCheck>
export type PipelineV2CheckExecution = PipelineCheckOutcome & PipelineV2CheckProcess

const CheckEffect = lazyZodSchema(() =>
  z.strictObject({
    kind: z.literal('checks'),
    effectId: z.string(),
    invocationId: pipelineV2Id,
    runId: pipelineV2Id,
    visitId: pipelineV2Id,
    instanceId: pipelineV2Id,
    definitionDigest: pipelineV2Digest,
    inputRevision: pipelineV2Revision,
    sourceRevision: pipelineV2Source,
    outcome: PipelineCheckOutcome
  })
)

export const PipelineV2CheckEffect = lazyZodSchema(() =>
  z.discriminatedUnion('process', [
    CheckEffect.extend(TerminatedCheck.shape),
    CheckEffect.extend(IncompleteCheck.shape)
  ])
)

export type PipelineV2CheckEffect = z.infer<typeof PipelineV2CheckEffect>
export type PipelineV2CheckPin = { invocationId: string; visitId: string }
export type CheckPrecondition = string | null | PipelineV2CheckPin

export function pipelineV2CheckIdentity(run: PipelineV2Run, invocation: PipelineV2Invocation) {
  return {
    kind: 'checks' as const,
    effectId: `pipeline-v2:${invocation.id}`,
    invocationId: invocation.id,
    runId: run.id,
    visitId: invocation.visitId,
    instanceId: run.workspace.instanceId,
    definitionDigest: run.definitionDigest,
    inputRevision: invocation.inputRevision,
    sourceRevision: invocation.sourceRevision
  }
}

export function pipelineV2CheckCategory(
  ids: string[],
  results: PipelineCheckResult[]
): PipelineCheckOutcome['category'] {
  if (
    results.length !== ids.length ||
    new Set(results.map((value) => value.id)).size !== ids.length ||
    results.some((value) => !ids.includes(value.id) || (value.code === null && !value.timedOut))
  ) {
    return 'unknown'
  }
  if (results.some((value) => value.code !== 0 || value.timedOut)) {
    return 'failed'
  }
  return results.some((value) => value.outputTruncated) ? 'unknown' : 'passed'
}

export function pipelineV2CheckSubmission(
  outcomeId: string,
  { body, results }: Pick<PipelineCheckOutcome, 'body' | 'results'>
): PipelineV2Submission {
  return {
    status: 'result',
    outcomeId,
    summary: body || 'Checks completed',
    evidence: { stage: 'checks', results }
  }
}
