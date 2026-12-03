import type { PipelineV2Command } from '../../../../shared/pipelines/v2/pipeline-v2-mutations'
import { isProjectedParallelStage, PARALLEL_SESSION_ID } from './pipeline-parallel-authority'
import {
  WorkflowContractUnsupported,
  type WorkflowParallelStage,
  type WorkflowPlan
} from '../../../../shared/pipelines/v3/workflow-contract'
import type { ParallelBranchResult } from '../../../../shared/pipelines/v3/pipeline-parallel-contracts'
import { isWorkflowParallelRun } from './workflow-native-run-binding'
import {
  digestPipelineJson,
  type PipelineJsonObject
} from '../../../../shared/pipelines/v3/canonical-json'
import { assertDataValue, assertObjectSchema } from '../../../../shared/pipelines/v3/data-schema'
import { bindWorkflowValues } from '../../../../shared/pipelines/v3/workflow-bindings'
import { evaluatePipelineEdges } from '../../../../shared/pipelines/v3/pipeline-condition-evaluator'
import type {
  PipelineV2Invocation,
  PipelineV2Run
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { OperationJournalPort } from './pipeline-operation-contract'
import { workflowEffectId } from './workflow-operation-identity'
import type { LoadedWorkflowParallel } from './workflow-parallel-admission'
import { matchesParallelCommandReceipt } from './workflow-parallel-commands'
import {
  parallelAcceptedOutputs,
  parallelView,
  type ParallelAttempt,
  type ParallelState
} from './pipeline-parallel-state'

export function workflowParallelOutput(
  loaded: LoadedWorkflowParallel,
  state: ParallelState,
  invocation: PipelineV2Invocation,
  candidateId: string
): PipelineJsonObject {
  const plan = loaded.envelope.body.plan
  const output = { branches: parallelAcceptedOutputs(state) }
  assertDataValue(output, loaded.plan.stage.outputSchema, plan.$defs)
  return bindWorkflowValues(plan, plan.outputs, plan.outputSchema, loaded.binding.input, [
    {
      stageId: loaded.plan.stage.id,
      visitId: state.scope.visitId,
      invocationId: invocation.id,
      candidateId,
      outputDigest: digestPipelineJson(output),
      output
    }
  ]).values
}

export async function workflowParallelSubmission(
  operations: Pick<OperationJournalPort, 'read'>,
  loaded: LoadedWorkflowParallel,
  run: PipelineV2Run,
  invocation: PipelineV2Invocation,
  state: ParallelState,
  observeAgent?: (attempt: ParallelAttempt) => Promise<ParallelBranchResult | undefined>
) {
  const view = parallelView(state)
  if (view.join !== 'accepted' && view.join !== 'failed') {
    return undefined
  }
  const complete = view.join === 'accepted'
  if (complete && !loaded.models) {
    workflowParallelOutput(loaded, state, invocation, invocation.candidateId ?? invocation.id)
  }
  if (loaded.models && complete) {
    workflowGroupedOutput(loaded.envelope.body.plan, loaded.plan.stage, state)
  }
  const decision = evaluatePipelineEdges(
    loaded.plan.stage.edges,
    complete
      ? { state: 'accepted', output: { branches: parallelAcceptedOutputs(state) } }
      : { state: 'failed' }
  )
  if (decision.result.kind === 'hold') {
    return undefined
  }
  const fence = {
    invocationId: invocation.id,
    inputRevision: invocation.inputRevision,
    sourceRevision: invocation.sourceRevision,
    expectedRunRevision: run.revision
  }
  const receipts: string[] = []
  for (const { desired, attempt, stageId } of state.branches) {
    if (!desired) {
      continue
    }
    if (attempt && loaded.models?.has(stageId)) {
      const proof = await observeAgent?.(attempt)
      if (!proof || digestPipelineJson(proof) !== digestPipelineJson(attempt.result)) {
        throw new Error('pipeline_parallel_branch_proof_missing')
      }
      continue
    }
    const receipt =
      attempt && (await operations.read(workflowEffectId(attempt.selector.invocationId)))
    const entry = loaded.plan.commands.get(stageId)
    if (
      !attempt ||
      !receipt ||
      !entry ||
      receipt.phase !== 'settled' ||
      !matchesParallelCommandReceipt(
        { attempt, entry, run, fence, binding: loaded.binding, envelope: loaded.envelope },
        receipt
      ) ||
      (attempt.result.state === 'complete'
        ? receipt.disposition !== 'accepted' ||
          receipt.acceptance?.outputDigest !== digestPipelineJson(attempt.result.output)
        : attempt.result.state !== 'failed' || receipt.disposition !== 'execution_failed') ||
      !attempt.result.evidence.some(
        ({ receiptId, digest }) =>
          receiptId === receipt.effect.receiptId && digest === digestPipelineJson(receipt)
      )
    ) {
      throw new Error('pipeline_parallel_branch_proof_missing')
    }
    receipts.push(receipt.effect.receiptId)
  }
  if (loaded.models) {
    return workflowGroupedSubmission(state)
  }
  const statement = complete ? 'Parallel Commands accepted' : 'Parallel Commands failed'
  return {
    status: 'result' as const,
    outcomeId: complete ? 'passed' : 'failed',
    summary: statement,
    evidence: {
      stage: 'generic' as const,
      statement,
      rationale: digestPipelineJson(receipts),
      files: []
    }
  }
}

export function assertWorkflowParallelCommand(
  run: PipelineV2Run,
  command: PipelineV2Command,
  read: (runId: string, visitId: string) => ParallelState | undefined
) {
  assertWorkflowGroupedSettlement(run, command, read)
  if (
    isWorkflowParallelRun(run.id) &&
    (['retry', 'reconcile', 'revalidate', 'extend_budget'].includes(command.kind) ||
      (command.kind === 'decide' && command.action === 'rework') ||
      (command.kind === 'reserve' && (command.purpose !== 'stage' || run.usedInvocations !== 0)))
  ) {
    throw new WorkflowContractUnsupported('workflow.parallel.nativeControl@1', 'resume')
  }
}

export function settleWorkflowParallelFailure(run: PipelineV2Run, kind: string) {
  if (kind !== 'settle' || run.activeInvocationId) {
    return
  }
  const visit = run.visits.find(({ id }) => id === run.currentVisitId)
  const candidate = run.candidates.find(({ id }) => id === visit?.candidateIds.at(-1))
  const invocation = run.invocations.find(({ id }) => id === candidate?.invocationId)
  if (
    visit &&
    invocation?.session?.sessionId === PARALLEL_SESSION_ID &&
    candidate?.result.status === 'result' &&
    candidate.result.outcomeId === 'failed'
  ) {
    visit.state = 'completed'
    delete visit.acceptedCandidateId
    delete run.pendingDecision
    delete run.pendingTransition
    delete run.waitReason
    run.state = 'failed'
    run.reason = isWorkflowParallelRun(run.id)
      ? 'Parallel Commands failed'
      : 'Parallel branches failed'
  }
}

export function workflowGroupedSubmission(state: ParallelState) {
  const join = parallelView(state).join
  if (join !== 'accepted' && join !== 'failed') {
    throw new Error('pipeline_parallel_join_unaccepted')
  }
  const statement = join === 'accepted' ? 'Parallel branches accepted' : 'Parallel branches failed'
  return {
    status: 'result' as const,
    outcomeId: join === 'accepted' ? 'passed' : 'failed',
    summary: statement,
    evidence: {
      stage: 'generic' as const,
      statement,
      rationale: digestPipelineJson({
        scope: state.scope,
        owner: state.owner,
        revision: state.revision,
        branches: state.branches.map(({ desired, attempt }) => ({
          pin: desired?.digest ?? null,
          selector: attempt?.selector ?? null,
          evidence: attempt?.result.evidence ?? [],
          acceptedByOwner: attempt?.acceptedByOwner ?? null,
          outputDigest:
            attempt?.result.state === 'complete' ? digestPipelineJson(attempt.result.output) : null
        }))
      }),
      files: []
    }
  }
}

export function workflowGroupedOutput(
  plan: WorkflowPlan,
  stage: WorkflowParallelStage,
  state: ParallelState
) {
  const { properties } = assertObjectSchema(stage.outputSchema, plan.$defs)
  const output = {
    branches: parallelAcceptedOutputs(state),
    ...(Object.hasOwn(properties, 'status') && { status: 'accepted' })
  }
  assertDataValue(output, stage.outputSchema, plan.$defs)
  return output
}

function assertWorkflowGroupedSettlement(
  run: PipelineV2Run,
  command: PipelineV2Command,
  read: (runId: string, visitId: string) => ParallelState | undefined
) {
  if (!isProjectedParallelStage(run)) {
    return
  }
  if (
    ![
      'reserve',
      'bind',
      'submit',
      'settle',
      'decide',
      'pause',
      'resume',
      'uncertain',
      'definition_disabled',
      'definition_enabled'
    ].includes(command.kind)
  ) {
    throw new WorkflowContractUnsupported('workflow.groupedComposition@1', 'resume')
  }
  if (
    command.kind === 'bind' &&
    (command.session.kind !== 'checks' ||
      command.session.sessionId !== PARALLEL_SESSION_ID ||
      command.session.compatibilityKey !== run.definitionDigest ||
      command.dispatchId !== command.invocationId)
  ) {
    throw new Error('pipeline_parallel_owner_changed')
  }
  if (
    command.kind !== 'submit' &&
    command.kind !== 'settle' &&
    (command.kind !== 'decide' || command.action !== 'accept')
  ) {
    return
  }
  const candidate = run.candidates.find(({ id }) =>
    command.kind === 'decide'
      ? id === command.candidateId
      : id ===
        run.invocations.find(({ id: invocationId }) => invocationId === command.invocationId)
          ?.candidateId
  )
  const invocation = run.invocations.find(
    ({ id }) => id === (command.kind === 'decide' ? candidate?.invocationId : command.invocationId)
  )
  const state = read(run.id, run.currentVisitId)
  const result = command.kind === 'submit' ? command.result : candidate?.result
  if (
    !state?.owner ||
    state.owner.invocationId !== invocation?.id ||
    !result ||
    digestPipelineJson(result) !== digestPipelineJson(workflowGroupedSubmission(state))
  ) {
    throw new Error('pipeline_parallel_branch_proof_missing')
  }
}
