import type {
  PipelineV2Candidate,
  PipelineV2Invocation
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { acceptedWorkerReport } from '../../orchestration/db/dispatch-context/worker-report-facts'
import {
  pipelineDispatchAuthority,
  pipelineDispatchBinding
} from '../../orchestration/db/runs/pipeline-run-authority'
import { reportCorrectsUnobservedPrompt } from '../../orchestration/workers/reports/worker-report-admission'
import { isEquivalentPaneKey } from '../../orchestration/db/pane-key-match'
import type { PipelineV2DispatchSettlement } from './pipeline-v2-native-disposition'

export function pipelineV2NativeSettlement(
  db: OrchestrationDb,
  invocation: PipelineV2Invocation,
  candidate?: PipelineV2Candidate,
  responsePinned = false
): PipelineV2DispatchSettlement {
  if (!invocation.dispatchId) {
    return 'pending'
  }
  const authority = pipelineDispatchAuthority(db, invocation.dispatchId)
  const dispatch = db.getDispatchContextById(invocation.dispatchId)
  if (!dispatch) {
    return 'unknown'
  }
  const terminal = ['completed', 'failed', 'circuit_broken'].includes(dispatch.status)
  if (authority && authority.invocationId !== invocation.id) {
    return 'unknown'
  }
  if (db.getDispatchContext(dispatch.task_id)?.id !== dispatch.id) {
    return 'superseded'
  }
  const worker = db.getWorkerDispatch(dispatch.id)
  if (worker?.state === 'stop_unknown') {
    return 'unknown'
  }
  const requiresResponse =
    authority?.completionMode === 'response' ||
    (invocation.session?.kind === 'structured' && authority?.completionMode !== 'report')
  if (!terminal) {
    return requiresResponse && !responsePinned ? 'unknown' : 'pending'
  }
  if (worker?.state === 'stopped') {
    return 'stopped'
  }
  if (dispatch.status === 'circuit_broken') {
    return 'circuit_broken'
  }
  const task = db.getTask(dispatch.task_id)
  if (!task || !worker) {
    return 'unknown'
  }
  const definiteFailure =
    worker.state === 'failed' &&
    worker.stage !== 'settled' &&
    !reportCorrectsUnobservedPrompt(dispatch, task)
  if (responsePinned || requiresResponse) {
    if (definiteFailure) {
      return 'interrupted'
    }
    return !responsePinned || worker.state === 'abandoned' ? 'unknown' : 'pending'
  }
  const succeeded = dispatch.status === 'completed'
  const outcome = succeeded ? 'succeeded' : 'failed'
  const report = acceptedWorkerReport(db, dispatch.id, outcome, 'worker_report:')
  if (
    worker.state !== outcome ||
    task.status !== (succeeded ? 'completed' : 'failed') ||
    report?.authorityId !== `run_home:${dispatch.run_id}` ||
    !isRecordedReport(task.result, report.id.slice('worker_report:'.length), outcome)
  ) {
    return definiteFailure ? 'interrupted' : 'unknown'
  }
  if (!succeeded) {
    return 'failed'
  }
  if (!candidate) {
    return 'unknown'
  }
  const session = invocation.session
  const pin =
    report.facet === 'worker_report' && report.payload.status === 'accepted'
      ? report.payload.candidatePin
      : undefined
  if (
    !pin ||
    pin.invocationId !== invocation.id ||
    pin.digest !== candidate.digest ||
    pin.binding !== pipelineDispatchBinding(dispatch) ||
    candidate.invocationId !== invocation.id ||
    candidate.dispatchId !== dispatch.id ||
    candidate.sessionId !== session?.sessionId ||
    (session.kind === 'structured'
      ? session.sessionId !== dispatch.assignee_orca_session_id
      : session.kind !== 'terminal' ||
        (session.paneKey
          ? !dispatch.assignee_pane_key ||
            !isEquivalentPaneKey(session.paneKey, dispatch.assignee_pane_key)
          : session.sessionId !== dispatch.assignee_handle))
  ) {
    return 'unknown'
  }
  return 'reported'
}

function isRecordedReport(result: string | null, messageId: string, outcome: string): boolean {
  try {
    const value: unknown = JSON.parse(result ?? 'null')
    return (
      !!value &&
      typeof value === 'object' &&
      'provenance' in value &&
      value.provenance === 'worker_report' &&
      'messageId' in value &&
      value.messageId === messageId &&
      'outcome' in value &&
      value.outcome === outcome
    )
  } catch {
    return false
  }
}
