import type { PipelineV2Run } from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { PipelineV2Command } from '../../../../shared/pipelines/v2/pipeline-v2-mutations'
import { WorkflowContractUnsupported } from '../../../../shared/pipelines/v3/workflow-contract'
import { isWorkflowCompositionRun } from '../../../../shared/pipelines/v3/workflow-command-profile'
import { isWorkflowMixedRun } from '../../../../shared/pipelines/v3/workflow-mixed-profile'
import {
  isWorkflowModelRun,
  pinsWorkflowModelResultSource,
  workflowModelInvocationRunId
} from './workflow-model-plan'
import { assertWorkflowModelEvidence } from './workflow-model-response'

export function assertWorkflowModelMutation(run: PipelineV2Run, command: PipelineV2Command) {
  if (!isWorkflowModelRun(run.id)) {
    return
  }
  const mixed = isWorkflowMixedRun(run.id)
  const composition = isWorkflowCompositionRun(run.id)
  const model = composition
    ? run.definition.stages.some(({ id, kind }) => id === run.stageId && kind === 'agent')
    : run.stageId === run.definition.entryStageId
  if (
    command.kind === 'retry' ||
    command.kind === 'extend_budget' ||
    (composition && command.kind === 'decide' && command.action === 'rework') ||
    ((mixed || composition) && command.kind === 'revalidate') ||
    (command.kind === 'reserve' &&
      (command.purpose !== 'stage' ||
        (model && !composition
          ? workflowModelInvocationRunId(command.invocationId) !== run.id ||
            run.usedInvocations !== 0
          : command.invocationId !== `${run.id}:invocation:${run.usedInvocations + 1}` ||
            run.invocations.some(({ visitId }) => visitId === run.currentVisitId))))
  ) {
    throw new WorkflowContractUnsupported(
      mixed ? 'workflow.mixedLinear@1' : 'model.singleOwnerGatedChat@1',
      'resume'
    )
  }
  if (command.kind === 'reserve' && command.sourceRevision !== run.sourceRevision) {
    throw new Error('pipeline_source_changed')
  }
  if (!model) {
    return
  }
  if (command.kind === 'bind' && command.session.kind !== 'structured') {
    throw new Error('pipeline_surface_changed')
  }
  if (
    pinsWorkflowModelResultSource(run.id) &&
    command.kind === 'observe_response' &&
    command.observation.category === 'result' &&
    !command.observation.workflowResultSourceRevision
  ) {
    throw new Error('pipeline_source_unavailable')
  }
  if (command.kind === 'submit' || command.kind === 'reconcile') {
    const invocation = run.invocations.find(({ id }) => id === command.invocationId)
    if (!invocation) {
      throw new Error('pipeline_invocation_conflict')
    }
    if (command.kind === 'submit') {
      assertWorkflowModelEvidence(
        run,
        invocation,
        command.result,
        invocation.responseObservation,
        command.sourceRevision
      )
    } else if (command.response) {
      const { observation, result, sourceRevision } = command.response
      assertWorkflowModelEvidence(run, invocation, result, observation, sourceRevision)
    } else if (!command.responseInterruption) {
      throw new Error('pipeline_response_outcome_unknown')
    }
  }
  if (command.kind === 'settle' || (command.kind === 'decide' && command.action === 'accept')) {
    const candidate = run.candidates.find(({ id, invocationId }) =>
      command.kind === 'settle' ? invocationId === command.invocationId : id === command.candidateId
    )
    const invocation = run.invocations.find(({ id }) => id === candidate?.invocationId)
    if (!candidate || !invocation || invocation.candidateId !== candidate.id) {
      throw new Error('pipeline_workflow_model_evidence_mismatch')
    }
    assertWorkflowModelEvidence(
      run,
      invocation,
      candidate.result,
      invocation.responseObservation,
      candidate.sourceRevision
    )
  }
}
