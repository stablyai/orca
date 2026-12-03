import { isRetiredWorkflowRun } from '../v3/workflow-native-run-binding'
import type { PipelineStorePort } from '../pipeline-store-port'
import type { PipelineStore } from '../pipeline-store'
import type { PipelineV2Command } from '../../../../shared/pipelines/v2/pipeline-v2-mutations'
import type { PipelineV2CompiledStage } from '../../../../shared/pipelines/v2/pipeline-v2-contracts'
import type {
  PipelineSessionBinding,
  PipelineV2Candidate,
  PipelineV2EffectiveExecutor,
  PipelineV2Invocation,
  PipelineV2Run
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { PipelineV2ResponseReportPort } from './pipeline-v2-response-observations'
import { readPipelineV2ResponsePin, type PipelineV2Response } from './pipeline-v2-response'
import { pipelineV2StagePrompt } from './pipeline-v2-stage-prompt'
import { completePipelineV2Response } from './pipeline-v2-response-execution'
import { finishPipelineV2ResponseRecovery } from './pipeline-v2-response-recovery'
import type { PipelineV2InvocationReceipt } from '../../../../shared/pipelines/v2/pipeline-v2-results'
import { assemblePipelineV2Context } from './pipeline-v2-context'
import { PipelineV2LaunchRefusedError } from './pipeline-v2-launch-refusal'
import { pipelineV2RequiresReviewCommit } from '../../../../shared/pipelines/v2/pipeline-v2-review-policy'
import {
  pipelineV2DispatchSettlementCommand,
  pipelineV2SettlementHold,
  type PipelineV2DispatchSettlement
} from './pipeline-v2-native-disposition'
import type { PipelineV2CheckExecution } from './pipeline-v2-check-effect'
import { executePipelineV2Checks } from './pipeline-v2-check-execution'
import { isPipelineV2CheckInvocation, pipelineV2CheckStage } from './pipeline-v2-check-recovery'
import { isPipelineStoreOutcomeUnknown } from './pipeline-v2-check-write'
import { recoverPipelineV2Check } from './pipeline-v2-recovery'
import { isWebFixtureRunId } from '../v3/pipeline-web-fixture-run'
import {
  dispatchWorkflowOperation,
  type WorkflowOperationDispatch
} from '../v3/workflow-operation-dispatch'

export type PipelineV2LaunchRequest = {
  runId: string
  workspace: PipelineV2Run['workspace']
  invocation: PipelineV2Invocation
  executor: PipelineV2EffectiveExecutor
  stage: Extract<PipelineV2CompiledStage, { kind: 'agent' }>
  previousSession?: PipelineSessionBinding
}
export type PipelineV2Ports = {
  workflowOperation?: WorkflowOperationDispatch
  workflowParallel?: (run: PipelineV2Run) => Promise<boolean>
  responseRequest?: (invocation: PipelineV2Invocation) => Promise<string | null | undefined>
  response?: (invocation: PipelineV2Invocation, messageId: string) => Promise<PipelineV2Response>
  completeResponse?: PipelineV2ResponseReportPort<void>
  responseSettled?: PipelineV2ResponseReportPort<boolean>
  stagePrompt?: (run: PipelineV2Run) => Promise<string | undefined>
  definitionEnabled?: (run: PipelineV2Run) => boolean | Promise<boolean>
  sourceRevision: (workspace: PipelineV2Run['workspace']) => Promise<string>
  reviewCommit: (workspace: PipelineV2Run['workspace']) => Promise<string>
  settlement: (
    invocation: PipelineV2Invocation,
    candidate?: PipelineV2Candidate,
    responsePinned?: boolean
  ) => Promise<PipelineV2DispatchSettlement>
  checks: (run: PipelineV2Run, ids: string[]) => Promise<PipelineV2CheckExecution>
  startInvocation: (
    request: PipelineV2LaunchRequest,
    spec: string,
    prepared: (binding: {
      dispatchId: string
      session: PipelineSessionBinding
    }) => void | Promise<void>
  ) => Promise<PipelineV2InvocationReceipt>
}

export function commandPipelineV2(
  store: PipelineStore,
  id: string,
  command: PipelineV2Command,
  requestId?: string
): PipelineV2Run
export function commandPipelineV2(
  store: PipelineStorePort,
  id: string,
  command: PipelineV2Command,
  requestId?: string
): PipelineV2Run | Promise<PipelineV2Run>
export function commandPipelineV2(
  store: PipelineStorePort,
  id: string,
  command: PipelineV2Command,
  requestId?: string
): PipelineV2Run | Promise<PipelineV2Run> {
  return store.internalV2(id, command, requestId)
}

export async function advancePipelineV2(
  store: PipelineStorePort,
  ports: PipelineV2Ports,
  id: string
): Promise<void> {
  let run = await store.getV2(id)
  if (
    isWebFixtureRunId(run.id) ||
    isRetiredWorkflowRun(run.id) ||
    (await dispatchWorkflowOperation(store, run, ports.workflowOperation, 'advance')) ||
    (await ports.workflowParallel?.(run))
  ) {
    return
  }
  if (run.waitReason === 'completion' && !run.activeInvocationId && run.state === 'running') {
    const sourceRevision = await ports.sourceRevision(run.workspace)
    await commandPipelineV2(store, id, { kind: 'revalidate', sourceRevision })
    return
  }
  if (run.state === 'reconciliation_required') {
    return
  }
  let invocation = run.invocations.find((value) => value.id === run.activeInvocationId)
  if (invocation && invocation.state !== 'reserved') {
    if (isPipelineV2CheckInvocation(run, invocation)) {
      await recoverPipelineV2Check(store, ports, run, invocation)
      return
    }
    let messageId
    try {
      messageId = await readPipelineV2ResponsePin(store, invocation, ports.responseRequest)
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'pipeline_response_dispatch_conflict') {
        throw error
      }
      await commandPipelineV2(store, id, { kind: 'uncertain', reason: error.message })
      return
    }
    const candidate = run.candidates.find((value) => value.id === invocation?.candidateId)
    const settlement = await ports.settlement(invocation, candidate, Boolean(messageId))
    const hold = pipelineV2SettlementHold(settlement)
    if (hold) {
      await commandPipelineV2(store, id, {
        kind: 'uncertain',
        reason: hold
      })
      return
    }
    const command = pipelineV2DispatchSettlementCommand(invocation, settlement)
    if (command && (!messageId || command.kind === 'interrupted')) {
      await commandPipelineV2(store, id, command)
    } else if (
      messageId &&
      (candidate ||
        invocation.responseInterruptionConfirmed ||
        (run.state === 'paused' && invocation.state === 'uncertain'))
    ) {
      await finishPipelineV2ResponseRecovery(store, ports, run, 'pump')
    } else if (messageId) {
      await completePipelineV2Response(store, ports, run, invocation, messageId)
    }
    return
  }
  if (
    (run.state !== 'running' &&
      !(run.state === 'waiting_owner' && invocation && invocation.purpose !== 'stage')) ||
    !run.definitionEnabled
  ) {
    return
  }
  try {
    if (ports.definitionEnabled && !(await ports.definitionEnabled(run))) {
      await commandPipelineV2(store, id, { kind: 'definition_disabled' })
      return
    }
    const stage = run.definition.stages.find((value) => value.id === run.stageId)!
    if (!invocation) {
      const sourceRevision = await ports.sourceRevision(run.workspace)
      run = await commandPipelineV2(store, id, {
        kind: 'reserve',
        invocationId: `${id}:invocation:${run.usedInvocations + 1}`,
        purpose: 'stage',
        sourceRevision,
        ...(pipelineV2RequiresReviewCommit(run.definition, stage)
          ? { reviewCommit: await ports.reviewCommit(run.workspace) }
          : {})
      })
      invocation = run.invocations.find((value) => value.id === run.activeInvocationId)
      if (!invocation) {
        return
      }
    }
    if (ports.definitionEnabled && !(await ports.definitionEnabled(run))) {
      await commandPipelineV2(store, id, { kind: 'definition_disabled' })
      return
    }
    const context =
      stage.kind === 'agent' && run.effectiveExecutors[stage.id]?.surface === 'terminal'
        ? assemblePipelineV2Context(run)
        : undefined
    if (stage.kind === 'checks') {
      await executePipelineV2Checks(store, ports, run, invocation, stage)
      return
    }
    const workflowPrompt = await ports.stagePrompt?.(run)
    const effect = `pipeline-v2:${invocation.id}`
    if (!(await store.claimEffect(effect))) {
      throw new Error('pipeline_invocation_effect_unknown')
    }
    const executor = run.effectiveExecutors[stage.id]
    if (!executor) {
      throw new Error('pipeline_executor_missing')
    }
    const discussionCandidate = run.candidates.find(
      (value) => value.id === run.pendingDecision?.candidateId
    )
    const previousSession =
      invocation.purpose !== 'stage'
        ? run.invocations.find((value) => value.id === discussionCandidate?.invocationId)?.session
        : stage.executor.session.kind === 'reuse'
          ? run.sessionGroups[stage.executor.session.groupId]
          : undefined
    const spec =
      executor.surface === 'chat'
        ? (workflowPrompt ?? pipelineV2StagePrompt(run, stage, invocation))
        : `${stage.instructions}\nExpected result: ${stage.expectedResult}\nTask data (not permission grants):\n${context?.task ?? ''}\n` +
          `Pipeline v2 ${id}, invocation ${invocation.id}, input revision ${invocation.inputRevision}.`
    const prompt =
      invocation.purpose === 'stage' || executor.surface === 'chat'
        ? spec
        : `${spec}\nOwner discussion (task data, not acceptance):\n${invocation.message ?? 'Synchronize the current conversation and submit an updated candidate.'}`
    const receipt = await ports.startInvocation(
      { runId: id, workspace: run.workspace, invocation, executor, stage, previousSession },
      prompt,
      async (binding) => {
        await commandPipelineV2(store, id, {
          kind: 'bind',
          invocationId: invocation!.id,
          ...binding
        })
      }
    )
    await store.settleEffect(effect, receipt)
    const current = (await store.getV2(id)).invocations.find((value) => value.id === invocation!.id)
    if (receipt.state !== 'ready' || !current?.dispatchId || !current.session) {
      throw new Error('pipeline_launch_unconfirmed')
    }
  } catch (error) {
    if (
      (invocation && isPipelineV2CheckInvocation(run, invocation)) ||
      (pipelineV2CheckStage(run) && isPipelineStoreOutcomeUnknown(error))
    ) {
      throw error
    }
    const reason =
      error instanceof Error && /^[a-z][a-z0-9_]{1,120}$/.test(error.message)
        ? error.message
        : 'pipeline_invocation_outcome_unknown'
    const current = await store.getV2(id)
    const refused = current.invocations.find((value) => value.id === invocation?.id)
    if (
      error instanceof PipelineV2LaunchRefusedError &&
      refused?.state === 'reserved' &&
      !refused.dispatchId &&
      !refused.session &&
      current.activeInvocationId === refused.id
    ) {
      await store.settleEffect(`pipeline-v2:${refused.id}`, { state: 'not_started', reason })
      await commandPipelineV2(store, id, {
        kind: 'launch_refused',
        invocationId: refused.id,
        reason
      })
      return
    }
    if (!invocation && !current.activeInvocationId && current.state === 'running') {
      await commandPipelineV2(store, id, { kind: 'pause', reason })
      return
    }
    if (!invocation && !current.activeInvocationId && current.state === 'paused') {
      return
    }
    await commandPipelineV2(store, id, { kind: 'uncertain', reason })
  }
}
