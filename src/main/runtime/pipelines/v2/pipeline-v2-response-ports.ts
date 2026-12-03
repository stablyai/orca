import { isWorkflowCompositionRun } from '../../../../shared/pipelines/v3/workflow-command-profile'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { PipelineV2Ports } from './pipeline-v2-execution'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readPipelineV2Response, type NativeResponseTextDecoder } from './pipeline-v2-response'
import {
  pipelineDispatchAuthority,
  pipelineDispatchBinding,
  pipelineResponseBindingMatches
} from '../../orchestration/db/runs/pipeline-run-authority'
import type {
  PipelineV2Candidate,
  PipelineV2Invocation
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { PipelineV2ResponseObservation } from '../../../../shared/pipelines/v2/pipeline-v2-response-observation'
import { pipelineV2ResponseDigest } from './pipeline-v2-response-observations'
import {
  readPipelineResponseReport,
  type PipelineResponseReport
} from '../../orchestration/db/dispatch-context/pipeline-report-authority'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import {
  pinsWorkflowModelResultSource,
  workflowUsesAgentCompletion,
  workflowModelInvocationRunId
} from '../v3/workflow-model-plan'
import { readWorkflowModelRun } from '../v3/workflow-model-runtime'
import { observeWorkflowModelOutput } from '../v3/workflow-model-response'
import { readWorkflowCompositionEvidence } from '../v3/workflow-composition-evidence'
import { validateWorkflowOperationBinding } from '../v3/workflow-operation-admission'
import type { WorkflowAcceptedVisit } from '../../../../shared/pipelines/v3/workflow-bindings'

function responseReport(
  db: OrchestrationDb,
  invocation: PipelineV2Invocation,
  observation: PipelineV2ResponseObservation,
  candidate?: PipelineV2Candidate
): PipelineResponseReport {
  const dispatch = invocation.dispatchId && db.getDispatchContextById(invocation.dispatchId)
  const session = invocation.session
  if (
    !dispatch ||
    session?.kind !== 'structured' ||
    Boolean(candidate) !== (observation.category === 'result') ||
    candidate?.id !== invocation.candidateId ||
    (candidate &&
      (candidate.invocationId !== invocation.id ||
        candidate.dispatchId !== dispatch.id ||
        candidate.sessionId !== session.sessionId))
  ) {
    throw new Error('pipeline_response_dispatch_conflict')
  }
  return {
    taskId: dispatch.task_id,
    dispatchId: dispatch.id,
    outcome: candidate?.result.status === 'result' ? 'succeeded' : 'failed',
    result: candidate?.result.summary ?? 'Agent turn ended without a valid stage result',
    pipelineResponse: {
      invocationId: invocation.id,
      sessionId: session.sessionId,
      requestMessageId: observation.requestMessageId,
      digest: pipelineV2ResponseDigest(invocation, observation, candidate),
      binding: pipelineDispatchBinding(dispatch)
    }
  }
}

export function pipelineV2ResponsePorts(
  runtime: OrcaRuntimeService,
  branch?: { decode: NativeResponseTextDecoder; completion: boolean }
): Pick<PipelineV2Ports, 'response' | 'completeResponse' | 'responseRequest' | 'responseSettled'> {
  const db = runtime.getOrchestrationDb()
  const nativeRequest = (invocation: PipelineV2Invocation) => {
    const id = invocation.dispatchId
    const authority = id && pipelineDispatchAuthority(db, id)
    if (!id || !authority || authority.completionMode !== 'response') {
      return undefined
    }
    const dispatch = db.getDispatchContextById(id)
    if (
      !dispatch ||
      authority.invocationId !== invocation.id ||
      invocation.session?.kind !== 'structured' ||
      dispatch.assignee_orca_session_id !== invocation.session.sessionId ||
      (authority.requestMessageId && !pipelineResponseBindingMatches(authority, dispatch))
    ) {
      throw new Error('pipeline_response_dispatch_conflict')
    }
    return {
      messageId: authority.requestMessageId,
      sessionId: authority.requestSessionId ?? invocation.session.sessionId
    }
  }
  const attestedReport = async (
    invocation: PipelineV2Invocation,
    observation: PipelineV2ResponseObservation,
    candidate?: PipelineV2Candidate
  ) => {
    const id = workflowModelInvocationRunId(invocation.id)
    if (id && pinsWorkflowModelResultSource(id)) {
      if (nativeRequest(invocation)?.messageId !== observation.requestMessageId) {
        throw new Error('pipeline_response_dispatch_conflict')
      }
      const store = runtime.pipelineRuntime.store
      await readWorkflowModelRun(store.templatesV3, await store.getV2(id))
    }
    return responseReport(db, invocation, observation, candidate)
  }
  return {
    responseRequest: async (invocation) => nativeRequest(invocation)?.messageId,
    responseSettled: async (invocation, observation, candidate) =>
      readPipelineResponseReport(db, await attestedReport(invocation, observation, candidate)),
    response: async (invocation, messageId) => {
      const session = invocation.session
      const host = getStructuredAgentSessionHost()
      if (session?.kind !== 'structured' || !host) {
        return { state: 'unverifiable' }
      }
      const native = nativeRequest(invocation)
      if (native && native.messageId !== messageId) {
        throw new Error('pipeline_response_dispatch_conflict')
      }
      const sessionId = native?.sessionId ?? session.sessionId
      const journal = (await host.conversation(sessionId)).journal
      const { snapshot } = await journal.reads.operationWindow({
        operationIds: [messageId],
        anchorsOnly: true,
        withoutTurnAhead: true,
        throughAnchoredTurns: true,
        withoutToolOutput: true,
        turnShape: true
      })
      const sends = snapshot.submissions.filter(
        (value) => value.clientMessageId === messageId || value.queuedMessageId === messageId
      )
      const accepted = sends.filter((value) => value.dispatchState === 'accepted')
      if (
        accepted.length === 1 &&
        accepted[0].acceptedSequence !== undefined &&
        (await journal.reads.input({ kind: 'sent-after', sequence: accepted[0].acceptedSequence }))
          .answer
      ) {
        return { state: 'unverifiable' }
      }
      const work = await host.currentWorkAtRest(sessionId)
      if (!work || !work.allowsObservation()) {
        return { state: 'unverifiable' }
      }
      if (work.working()) {
        return { state: 'pending' }
      }
      if (sends.length === 0) {
        return { state: 'unverifiable' }
      }
      if (branch) {
        if (native?.sessionId !== session.sessionId || snapshot.sessionId !== session.sessionId) {
          throw new Error('pipeline_response_dispatch_conflict')
        }
        return readPipelineV2Response(snapshot, messageId, branch.decode, branch.completion)
      }
      const modelRunId = workflowModelInvocationRunId(invocation.id)
      if (!modelRunId) {
        return readPipelineV2Response(snapshot, messageId)
      }
      const store = runtime.pipelineRuntime.store
      const run = await store.getV2(modelRunId)
      if (
        native?.sessionId !== session.sessionId ||
        native.messageId !== messageId ||
        snapshot.sessionId !== session.sessionId ||
        run.activeInvocationId !== invocation.id ||
        !run.invocations.some(
          (saved) =>
            saved.id === invocation.id &&
            saved.dispatchId === invocation.dispatchId &&
            saved.session?.sessionId === session.sessionId
        )
      ) {
        throw new Error('pipeline_response_dispatch_conflict')
      }
      const context = await readWorkflowModelRun(store.templatesV3, run)
      const composition = isWorkflowCompositionRun(run.id)
      if (!composition && invocation.sourceRevision !== context.binding.admission.sourceRevision) {
        throw new Error('pipeline_source_changed')
      }
      let predecessors: readonly WorkflowAcceptedVisit[] | undefined
      if (composition && 'end' in context.stage.edges[0].to) {
        const { binding, envelope } = await validateWorkflowOperationBinding(store.templatesV3, run)
        predecessors = (
          await readWorkflowCompositionEvidence(
            run,
            binding,
            envelope,
            store.operationsV3,
            store.parallelV3
          )
        ).accepted
      }
      return readPipelineV2Response(
        snapshot,
        messageId,
        (text, observation) =>
          observeWorkflowModelOutput(context, invocation, text, observation, predecessors),
        workflowUsesAgentCompletion(context.stage, context.command)
      )
    },
    completeResponse: async (invocation, observation, candidate) => {
      const report = await attestedReport(invocation, observation, candidate)
      const settled = db.settleWorkerReport(report)
      if (settled.action !== 'settled') {
        if (settled.code === 'stale_dispatch') {
          throw new Error('pipeline_response_dispatch_conflict')
        }
        if (db.isWorkerStopRequested(report.dispatchId)) {
          throw new Error('pipeline_response_native_stop')
        }
        throw new Error('pipeline_response_settlement_unconfirmed')
      }
    }
  }
}
