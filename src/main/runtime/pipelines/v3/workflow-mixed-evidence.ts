import type { PipelineV2Run } from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { WorkflowEnvelope } from '../../../../shared/pipelines/v3/workflow-contract'
import { isWorkflowMixedRun } from '../../../../shared/pipelines/v3/workflow-mixed-profile'
import {
  acceptedWorkflowModelEvidence,
  acceptedWorkflowModelVisit
} from './workflow-model-response'
import { lowerWorkflowMixed } from './workflow-mixed-plan'
import { isWorkflowCommandRun } from '../../../../shared/pipelines/v3/workflow-command-definition'

export function mixedWorkflowPredecessors(run: PipelineV2Run, envelope: WorkflowEnvelope) {
  if (!isWorkflowMixedRun(run.id)) {
    return []
  }
  const { stage: model, operation } = lowerWorkflowMixed(envelope, 'resume')
  const completion = isWorkflowCommandRun(run.id) && model.resultMode !== 'json'
  const accepted = completion
    ? undefined
    : acceptedWorkflowModelVisit(run, envelope.body.plan, model).accepted
  const previous = run.visits.at(-2)
  const current = run.visits.at(-1)
  if (
    !current ||
    !previous ||
    run.stageId !== operation.id ||
    current.stageId !== operation.id ||
    current.id !== run.currentVisitId ||
    run.visits.length !== 2 ||
    previous.stageId !== model.id ||
    previous.state !== 'completed' ||
    !previous.acceptedCandidateId ||
    current.handoff?.candidateId !== previous.acceptedCandidateId ||
    current.handoff.fromVisitId !== previous.id
  ) {
    throw new Error('pipeline_mixed_acceptance_missing')
  }
  if (!accepted) {
    const { candidate } = acceptedWorkflowModelEvidence(run, model.id)
    if (current.handoff?.candidateId !== candidate.id) {
      throw new Error('pipeline_mixed_acceptance_missing')
    }
    return []
  }
  return [accepted]
}
