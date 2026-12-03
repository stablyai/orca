import { defineMethod } from '../../core'
import {
  PipelineV2WorkerContextParams,
  PipelineV2WorkerSubmitParams
} from '../../../../../shared/rpc-contract/pipeline-v2-worker-params'
import { attestedPipelineDispatch } from './pipeline-caller-dispatch'
import { assemblePipelineV2Context } from '../../../pipelines/v2/pipeline-v2-context'
import { validatePipelineFileEvidence } from '../../../pipelines/pipeline-evidence'
import { scopedPipelineV2 } from './pipeline-v2-scope'
import { pipelineV2RequiresReviewCommit } from '../../../../../shared/pipelines/v2/pipeline-v2-review-policy'
import { pipelineDispatchAuthority } from '../../../orchestration/db/runs/pipeline-run-authority'
import { pinPipelineCandidate } from '../../../orchestration/db/dispatch-context/pipeline-candidate-pin'
import { readPipelineV2ResponsePin } from '../../../pipelines/v2/pipeline-v2-response'
import { pipelineV2Fingerprint } from '../../../../../shared/pipelines/v2/pipeline-v2-fingerprint'

export const PIPELINE_V2_WORKER_METHODS = [
  defineMethod({
    name: 'pipeline.v2.context',
    permission: 'workspace',
    params: PipelineV2WorkerContextParams,
    handler: async (input, ctx) => {
      const service = ctx.runtime.pipelineRuntime
      const run = await scopedPipelineV2(ctx, input)
      const visit = input.visitId
        ? run.visits.find((value) => value.id === input.visitId)
        : undefined
      if (input.visitId && !visit) {
        throw new Error('pipeline_visit_missing')
      }
      const view = visit
        ? {
            ...run,
            stageId: visit.stageId,
            currentVisitId: visit.id,
            activeInvocationId: visit.id === run.currentVisitId ? run.activeInvocationId : undefined
          }
        : run
      const history = await service.store.historyContext(run.id, input)
      if (
        input.artifactId &&
        visit &&
        !history &&
        !view.candidates.some(
          (value) => value.id === input.artifactId && value.visitId === visit.id
        )
      ) {
        throw new Error('pipeline_artifact_not_found')
      }
      const context =
        history ??
        (input.visitCursor !== undefined
          ? assemblePipelineV2Context(run, { visitCursor: input.visitCursor, limit: input.limit })
          : input.artifactId
            ? assemblePipelineV2Context(view, { artifactId: input.artifactId })
            : input.artifactCursor !== undefined
              ? assemblePipelineV2Context(
                  visit
                    ? {
                        ...view,
                        candidates: view.candidates.filter((value) => value.visitId === visit.id)
                      }
                    : view,
                  { artifactCursor: input.artifactCursor, limit: input.limit }
                )
              : assemblePipelineV2Context(view))
      return {
        contractVersion: 2 as const,
        ...context,
        historical: visit ? visit.id !== run.currentVisitId : false,
        sourceRevision: await service.v2Ports.sourceRevision(run.workspace)
      }
    }
  }),
  defineMethod({
    name: 'pipeline.v2.submit',
    permission: 'workspace',
    params: PipelineV2WorkerSubmitParams,
    handler: async ({ id, mutation }, ctx) => {
      const service = ctx.runtime.pipelineRuntime
      const run = await service.store.getV2(id)
      await service.assertWorkspace(run.workspace)
      const command = mutation.command
      if (command.kind !== 'submit') {
        throw new Error('pipeline_submission_denied')
      }
      const db = ctx.runtime.getOrchestrationDb()
      const dispatch = await attestedPipelineDispatch(ctx, run.workspace.id, command.dispatchId)
      const invocation = run.invocations.find((value) => value.id === command.invocationId)
      const stage = run.definition.stages.find((value) => value.id === invocation?.stageId)
      const mode = pipelineDispatchAuthority(db, dispatch.id)?.completionMode
      if (
        !invocation ||
        invocation.dispatchId !== dispatch.id ||
        stage?.kind !== 'agent' ||
        mode === 'response' ||
        (invocation.session?.kind === 'structured' && mode !== 'report') ||
        (await readPipelineV2ResponsePin(service.store, invocation))
      ) {
        throw new Error('pipeline_submission_denied')
      }
      const receipt = await service.store.receiptV2(id, mutation.requestId)
      if (receipt && receipt.payloadDigest !== pipelineV2Fingerprint({ id, ...mutation })) {
        throw new Error('pipeline_request_conflict')
      }
      if (!receipt) {
        if (
          run.activeInvocationId !== invocation.id ||
          !['pending', 'dispatched'].includes(dispatch.status) ||
          dispatch.capability_revoked_at
        ) {
          throw new Error('pipeline_submission_denied')
        }
        if (
          pipelineV2RequiresReviewCommit(run.definition, stage) &&
          (!invocation.reviewCommit ||
            (await service.v2Ports.reviewCommit(run.workspace)) !== invocation.reviewCommit)
        ) {
          throw new Error('pipeline_review_commit_changed')
        }
        if (command.result.evidence?.stage === 'docs') {
          await validatePipelineFileEvidence(run, command.result.evidence)
        }
      }
      pinPipelineCandidate(db, dispatch, invocation.id, {
        kind: 'prepare',
        replay: Boolean(receipt)
      })
      if (
        !receipt &&
        (await service.v2Ports.sourceRevision(run.workspace)) !== command.sourceRevision
      ) {
        throw new Error('pipeline_source_changed')
      }
      const next = await service.store.commandV2(id, mutation)
      const accepted = next.invocations.find((value) => value.id === invocation.id)
      const candidate = next.candidates.find((value) => value.id === accepted?.candidateId)
      if (!candidate || candidate.dispatchId !== dispatch.id) {
        throw new Error('pipeline_candidate_conflict')
      }
      await attestedPipelineDispatch(ctx, run.workspace.id, dispatch.id)
      pinPipelineCandidate(db, dispatch, invocation.id, { kind: 'pin', digest: candidate.digest })
      service.wake()
      return {
        contractVersion: 2 as const,
        receipt: await service.store.receiptV2(id, mutation.requestId)
      }
    }
  })
]
