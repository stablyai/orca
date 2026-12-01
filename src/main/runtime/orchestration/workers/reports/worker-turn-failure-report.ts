import { ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_PROTOCOL_VERSION } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { ellipsizeCodeUnits } from '../../../../../shared/text/surrogate-safe-text-slice'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { workerReportObservation, workerReportResult } from './worker-report-observation'
import { redactFailure } from '../turn-stops/worker-turn-stop-wording'
import {
  workerTurnStopDispatchId,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from '../turn-stops/worker-turn-stop-report'
import { dispatchReportMailbox } from './dispatch-report-mailbox'
import { isWorkerStateIn, SETTLEABLE_WORKER_STATES } from './worker-report-admission'

export type WorkerTurnFailure = { from: string; text: string; detail?: string; kind?: string }

export function workerFailureBody(failure: WorkerTurnFailure): string {
  return ellipsizeCodeUnits(
    redactFailure(failure.detail ? `${failure.text}\n\n${failure.detail}` : failure.text),
    2000
  )
}

/** Settlement and coordinator mail share the same commit as a report sent by the worker. */
export function reportWorkerTurnFailure(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  failure: WorkerTurnFailure,
  deps: WorkerTurnStopReportDeps,
  stored: () => void = () => {}
): boolean {
  const dispatchId = workerTurnStopDispatchId(target)
  const taskId = target.kind === 'local' ? target.dispatch.task_id : target.attachment.task_id
  const id = `msg_worker_turn_failed_${dispatchId}`
  const message = {
    from: failure.from,
    subject: 'Worker failed on an agent error',
    body: workerFailureBody(failure),
    type: 'worker_done' as const,
    priority: 'high' as const,
    payload: JSON.stringify({
      dispatchId,
      taskId,
      outcome: 'failed',
      stopReason: 'errored',
      ...(failure.kind ? { failureKind: failure.kind } : {})
    })
  }
  try {
    if (target.kind === 'remote') {
      return db.commitWorkerDoneMessageMutation(() => {
        const attachment = db.getRemoteDispatchAttachment(dispatchId)
        if (
          !attachment ||
          attachment.process_incarnation !== target.attachment.process_incarnation ||
          db.isWorkerStopRequested(dispatchId)
        ) {
          stored()
          return true
        }
        if (!isWorkerStateIn(SETTLEABLE_WORKER_STATES, attachment.state)) {
          if (attachment.state === 'starting') {
            return false
          }
          stored()
          return true
        }
        if (db.hasPendingFederatedWorkerReport(dispatchId)) {
          return false
        }
        db.enqueueFederationRelay({
          dispatchId,
          direction: 'to_home',
          kind: 'worker_done',
          messageId: id,
          payload: JSON.stringify({ ...message, threadId: null }),
          ...(attachment.protocol_version <
          ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_PROTOCOL_VERSION
            ? { settleRemoteOutcome: 'failed' as const }
            : {})
        })
        stored()
        return true
      })
    }
    const sent = db.commitWorkerDoneMessageMutation(() => {
      const current = db.getDispatchContextById(dispatchId)
      if (
        (current?.status !== 'pending' && current?.status !== 'dispatched') ||
        current.assignee_handle !== target.dispatch.assignee_handle ||
        current.process_incarnation !== target.dispatch.process_incarnation ||
        db.isWorkerStopRequested(dispatchId)
      ) {
        stored()
        return null
      }
      const settlement = db.settleWorkerReportInTransaction({
        taskId,
        dispatchId,
        outcome: 'failed',
        result: workerReportResult({ ...message, id, outcome: 'failed' }),
        observation: workerReportObservation({
          id,
          run_id: current.run_id,
          created_at: new Date().toISOString()
        }),
        coalescePeerState: true
      })
      if (settlement.action === 'rejected') {
        throw new Error(settlement.reason)
      }
      const mail = db.insertMessage({
        ...message,
        id,
        to:
          (db.getRun(current.run_id)?.legacy === 1
            ? db.getActiveCoordinatorRun()?.coordinator_handle
            : undefined) ?? dispatchReportMailbox(db, current),
        senderPaneKey: current.assignee_pane_key ?? undefined,
        senderDispatchId: dispatchId,
        runId: current.run_id
      })
      stored()
      return mail
    })
    if (sent) {
      try {
        deps.notify(sent.to_handle, sent.type)
      } catch (error) {
        console.warn('[orchestration] waking for a failed worker turn failed', dispatchId, error)
      }
    }
    return true
  } catch (error) {
    console.warn('[orchestration] reporting a failed worker turn failed', dispatchId, error)
    return false
  }
}
