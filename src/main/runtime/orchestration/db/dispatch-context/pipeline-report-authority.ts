import type { OrchestrationDb } from '../orchestration-db'
import type {
  DispatchContextRow,
  WorkerReportOutcome,
  WorkerReportSettlement
} from '../orchestration-records'
import {
  pipelineDispatchAuthority,
  pipelineDispatchBinding,
  pipelineResponseBindingMatches
} from '../runs/pipeline-run-authority'
import { pipelineCandidatePin } from './pipeline-candidate-pin'
import { acceptedWorkerReport, type WorkerReportObservation } from './worker-report-facts'

export type PipelineResponseAuthority = {
  invocationId: string
  sessionId: string
  requestMessageId: string
  digest: string
  binding: string
}

export type PipelineResponseReport = {
  taskId: string
  dispatchId: string
  outcome: WorkerReportOutcome
  result: string
  pipelineResponse: PipelineResponseAuthority
}

export function pipelineReportAuthority(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  response: PipelineResponseAuthority | undefined,
  observation: WorkerReportObservation | undefined
):
  | Extract<WorkerReportSettlement, { action: 'rejected' }>
  | {
      action: 'admitted'
      exact: boolean
      observation?: WorkerReportObservation
    } {
  const authority = pipelineDispatchAuthority(db, dispatch.id)
  const terminal = authority?.completionMode === 'report' || pipelineCandidatePin(db, dispatch.id)
  const exact = Boolean(authority || terminal || response)
  if (
    (authority?.completionMode === 'response' && (!response || !authority.requestMessageId)) ||
    (terminal && (response || !observation))
  ) {
    return {
      action: 'rejected',
      code: 'inactive_dispatch',
      reason: `Dispatch ${dispatch.id} requires its assigned pipeline completion protocol.`
    }
  }
  if (
    (response &&
      (dispatch.assignee_orca_session_id !== response.sessionId ||
        pipelineDispatchBinding(dispatch) !== response.binding ||
        (authority
          ? authority.invocationId !== response.invocationId ||
            authority.requestMessageId !== response.requestMessageId ||
            !pipelineResponseBindingMatches(authority, dispatch)
          : dispatch.consumer_generation !== 1))) ||
    (exact && db.getDispatchContext(dispatch.task_id)?.id !== dispatch.id)
  ) {
    return {
      action: 'rejected',
      code: 'stale_dispatch',
      reason: `Dispatch ${dispatch.id} does not match the current pipeline assignment.`
    }
  }
  if (exact && (db.isWorkerStopRequested(dispatch.id) || dispatch.status === 'circuit_broken')) {
    return {
      action: 'rejected',
      code: 'inactive_dispatch',
      reason: `Dispatch ${dispatch.id} is fenced by native stop or circuit break.`
    }
  }
  return {
    action: 'admitted',
    exact,
    observation: response
      ? {
          id: `pipeline_response:${dispatch.id}:${response.digest}`,
          authorityId: `pipeline_observer:${response.sessionId}`,
          responseBinding: response.binding,
          homeReceivedAt: Date.now()
        }
      : observation
  }
}

export function matchesPipelineResponseReport(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  report: Pick<PipelineResponseReport, 'outcome' | 'result'>,
  observation: WorkerReportObservation
): boolean {
  const task = db.getTask(dispatch.task_id)
  const worker = db.getWorkerDispatch(dispatch.id)
  const status = report.outcome === 'succeeded' ? 'completed' : 'failed'
  const fact = acceptedWorkerReport(db, dispatch.id, report.outcome, observation)
  return (
    dispatch.status === status &&
    task?.status === status &&
    task.result === report.result &&
    worker?.state === report.outcome &&
    worker.stage === 'settled' &&
    fact?.facet === 'worker_report' &&
    fact.payload.status === 'accepted' &&
    (fact.payload.responseBinding ?? pipelineDispatchAuthority(db, dispatch.id)?.requestBinding) ===
      observation.responseBinding
  )
}

export function readPipelineResponseReport(
  db: OrchestrationDb,
  report: PipelineResponseReport
): boolean {
  db.db.exec('BEGIN')
  try {
    const dispatch = db.getDispatchContextById(report.dispatchId)
    if (!dispatch || dispatch.task_id !== report.taskId) {
      throw new Error('pipeline_response_dispatch_conflict')
    }
    const admission = pipelineReportAuthority(db, dispatch, report.pipelineResponse, undefined)
    if (admission.action === 'rejected') {
      if (db.isWorkerStopRequested(dispatch.id)) {
        throw new Error('pipeline_response_native_stop')
      }
      throw new Error('pipeline_response_dispatch_conflict')
    }
    if (['pending', 'dispatched'].includes(dispatch.status)) {
      return false
    }
    if (
      !admission.observation ||
      !matchesPipelineResponseReport(db, dispatch, report, admission.observation)
    ) {
      throw new Error('pipeline_response_settlement_unconfirmed')
    }
    return true
  } finally {
    db.db.exec('ROLLBACK')
  }
}
