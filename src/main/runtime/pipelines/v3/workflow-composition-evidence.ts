import { digestPipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import { isWorkflowParallelStage } from '../../../../shared/pipelines/v3/workflow-parallel-validation'
import type { ParallelJournalPort } from './pipeline-parallel-store-port'
import type { ParallelState } from './pipeline-parallel-state'
import { workflowGroupedOutput, workflowGroupedSubmission } from './workflow-parallel-join'
import { PARALLEL_SESSION_ID } from './pipeline-parallel-authority'
import type { PipelineV2Run } from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { WorkflowEnvelope } from '../../../../shared/pipelines/v3/workflow-contract'
import type { WorkflowAcceptedVisit } from '../../../../shared/pipelines/v3/workflow-bindings'
import type { OperationJournalPort, OperationReceipt } from './pipeline-operation-contract'
import type { WorkflowOperationBinding } from './workflow-operation-admission'
import { workflowAcceptedVisit, workflowEffectId } from './workflow-operation-decision'
import { acceptedWorkflowModelEvidence, modelVisitOutput } from './workflow-model-response'

export function workflowCompositionEvidence(
  run: PipelineV2Run,
  binding: WorkflowOperationBinding,
  envelope: WorkflowEnvelope,
  readReceipt: (id: string) => OperationReceipt | undefined,
  includeCurrent = false,
  readParallel?: (visitId: string) => ParallelState | undefined
) {
  const { plan } = envelope.body
  const accepted: WorkflowAcceptedVisit[] = []
  const agents: {
    stageId: string
    visitId: string
    invocationId: string
    candidateId: string
    edgeId: string
    sourceRevision: string
    observation: ReturnType<typeof acceptedWorkflowModelEvidence>['observation']
  }[] = []
  const joins: { stageId: string; visitId: string; candidateId: string; edgeId: string }[] = []
  let source = binding.admission.sourceRevision
  const visits = includeCurrent ? run.visits : run.visits.slice(0, -1)
  for (const [index, visit] of visits.entries()) {
    const stage = plan.stages.find(({ id }) => id === visit.stageId)
    const invocation = run.invocations.find(({ visitId }) => visitId === visit.id)
    if (
      !stage ||
      !invocation ||
      visit.state !== 'completed' ||
      invocation.state !== 'settled' ||
      invocation.id !== `${run.id}:invocation:${index + 1}` ||
      invocation.stageId !== stage.id ||
      invocation.sourceRevision !== source
    ) {
      throw new Error('pipeline_composition_predecessor_mismatch')
    }
    if (stage.kind === 'model') {
      const { candidate, observation } = acceptedWorkflowModelEvidence(
        run,
        stage.id,
        visit,
        invocation.responseObservation?.workflowResultSourceRevision
      )
      const edge = stage.edges[0]
      const next = run.visits[index + 1]
      if (
        'stageId' in edge.to
          ? next?.stageId !== edge.to.stageId || next.handoff?.candidateId !== candidate.id
          : next || !includeCurrent || run.state !== 'completed'
      ) {
        throw new Error('pipeline_composition_predecessor_mismatch')
      }
      source = candidate.sourceRevision
      agents.push({
        stageId: stage.id,
        visitId: visit.id,
        invocationId: invocation.id,
        candidateId: candidate.id,
        edgeId: edge.id,
        sourceRevision: source,
        observation
      })
      if (stage.resultMode === 'json') {
        accepted.unshift(
          modelVisitOutput(plan, stage, invocation, candidate.id, observation.rawResponse!)
        )
      }
    } else if (isWorkflowParallelStage(stage)) {
      const state = readParallel?.(visit.id)
      const candidate = run.candidates.find(({ id }) => id === visit.acceptedCandidateId)
      const edge = stage.edges.find(({ on }) => on === 'accepted')!
      const next = run.visits[index + 1]
      if (
        !state ||
        state.scope.runId !== run.id ||
        state.scope.stageId !== stage.id ||
        state.scope.visitId !== visit.id ||
        state.scope.workspaceId !== run.workspace.id ||
        state.scope.workspaceInstanceId !== run.workspace.instanceId ||
        state.scope.projectId !== binding.parallelProjectId ||
        state.owner?.invocationId !== invocation.id ||
        state.owner.inputRevision !== invocation.inputRevision ||
        state.owner.sourceRevision !== invocation.sourceRevision ||
        invocation.session?.sessionId !== PARALLEL_SESSION_ID ||
        !candidate ||
        invocation.candidateId !== candidate.id ||
        candidate.visitId !== visit.id ||
        candidate.invocationId !== invocation.id ||
        candidate.sourceRevision !== invocation.sourceRevision ||
        digestPipelineJson(candidate.result) !==
          digestPipelineJson(workflowGroupedSubmission(state)) ||
        ('stageId' in edge.to
          ? next?.stageId !== edge.to.stageId || next.handoff?.candidateId !== candidate.id
          : next || !includeCurrent || run.state !== 'completed')
      ) {
        throw new Error('pipeline_parallel_branch_proof_missing')
      }
      joins.push({
        stageId: stage.id,
        visitId: visit.id,
        candidateId: candidate.id,
        edgeId: edge.id
      })
      const output = workflowGroupedOutput(plan, stage, state)
      accepted.unshift({
        stageId: stage.id,
        visitId: visit.id,
        invocationId: invocation.id,
        candidateId: candidate.id,
        outputDigest: digestPipelineJson(output),
        output
      })
    } else {
      const receipt = readReceipt(workflowEffectId(invocation.id))
      if (!receipt) {
        throw new Error('pipeline_operation_acceptance_missing')
      }
      accepted.unshift(workflowAcceptedVisit(run, binding, envelope, invocation, receipt, accepted))
    }
  }
  const current =
    !includeCurrent && run.invocations.find(({ visitId }) => visitId === run.currentVisitId)
  if (source !== (current ? current.sourceRevision : run.sourceRevision)) {
    throw new Error('pipeline_source_changed')
  }
  return { accepted, agents, joins }
}

export async function readWorkflowCompositionEvidence(
  run: PipelineV2Run,
  binding: WorkflowOperationBinding,
  envelope: WorkflowEnvelope,
  operations: Pick<OperationJournalPort, 'read'>,
  parallel?: Pick<ParallelJournalPort, 'read'>,
  includeCurrent = false
) {
  const commandIds = new Set(Object.keys(envelope.body.commands ?? {}))
  const receipts = new Map(
    await Promise.all(
      run.invocations
        .filter(
          ({ stageId, visitId }) =>
            commandIds.has(stageId) && (includeCurrent || visitId !== run.currentVisitId)
        )
        .map(async ({ id }) => {
          const effectId = workflowEffectId(id)
          return [effectId, await operations.read(effectId)] as const
        })
    )
  )
  const groups = new Set(
    envelope.body.plan.stages.filter(isWorkflowParallelStage).map(({ id }) => id)
  )
  const states = new Map(
    await Promise.all(
      run.visits
        .filter(
          ({ id, stageId }) => groups.has(stageId) && (includeCurrent || id !== run.currentVisitId)
        )
        .map(
          async ({ id, stageId }) =>
            [
              id,
              await parallel?.read({
                runId: run.id,
                visitId: id,
                stageId,
                workspaceId: run.workspace.id,
                workspaceInstanceId: run.workspace.instanceId,
                hostId: run.workspace.hostId,
                projectId: binding.parallelProjectId!
              })
            ] as const
        )
    )
  )
  return workflowCompositionEvidence(
    run,
    binding,
    envelope,
    (id) => receipts.get(id),
    includeCurrent,
    (id) => states.get(id)
  )
}
