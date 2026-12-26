import { OrchestrationStore } from '../db/orchestration-store'
import type {
  MessageType,
  MessagePriority,
  MessageRow,
  WorkerReportOutcome,
  WorkerReportSettlement
} from '../db/orchestration-records'
import { OrchestrationError } from '../orchestration-error'
import { updateDispatchProgressNoteInTransaction } from '../db/dispatch-context/dispatch-progress'
import { ownsTurnFailure } from '../db/dispatch-context/dispatch-worker-result'
import { workerReportObservation } from '../workers/reports/worker-report-observation'
import { formatWorkerStatusNote } from '../../rpc/methods/orchestration/messaging/worker-status-note'

export class FederationRelayImportStore extends OrchestrationStore {
  importFederatedRelayItem(params: {
    dispatchId: string
    sequence: number
    message: {
      id: string
      runId: string
      from: string
      senderUnverified?: boolean
      to: string
      subject: string
      body: string
      type: MessageType
      priority: MessagePriority
      threadId?: string
      replyTo?: string
      payload?: string
    }
    lifecycle:
      | { kind: 'none' }
      | { kind: 'heartbeat'; at: string }
      | {
          kind: 'worker_report'
          taskId: string
          outcome: WorkerReportOutcome
          result: string
        }
      | { kind: 'rejected'; code: string; reason: string }
  }): {
    message: MessageRow
    duplicate: boolean
    lifecycle?: WorkerReportSettlement | { action: 'rejected'; code: string; reason: string }
  } {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const federated = this.orchestration.federatedDispatches.getFederatedDispatch(
        params.dispatchId
      )
      if (!federated) {
        throw new OrchestrationError(
          'dispatch_not_found',
          `Federated Dispatch ${params.dispatchId} was not found.`
        )
      }
      const duplicate = params.sequence <= federated.to_home_imported_sequence
      if (duplicate && !this.orchestration.inbox.getMessageById(params.message.id)) {
        throw new OrchestrationError(
          'operation_unknown',
          `Federated relay sequence ${params.sequence} was committed without its message.`
        )
      }
      if (!duplicate && params.sequence !== federated.to_home_imported_sequence + 1) {
        throw new OrchestrationError(
          'operation_unknown',
          `Federated relay for ${params.dispatchId} is not contiguous after sequence ${federated.to_home_imported_sequence}.`
        )
      }

      let progressUpdated = false
      let message = this.orchestration.inbox.getMessageById(params.message.id)
      if (!message) {
        message = this.orchestration.messages.insertMessage({
          ...params.message,
          senderDispatchId: params.dispatchId
        })
        // A worker's non-reply status to its Run home records a passive progress note instead of waking.
        // Older remote hosts send replies as status with threadId and no replyTo; preserve those as waking.
        if (message.type === 'status' && !params.message.replyTo && !params.message.threadId) {
          const note = formatWorkerStatusNote(params.message.subject, params.message.body)
          progressUpdated = updateDispatchProgressNoteInTransaction(this.orchestration, {
            dispatchId: params.dispatchId,
            note
          })
          this.orchestration.inbox.markAsRead([message.id], { kind: 'orca' })
          message = { ...message, read: 1 }
        }
      } else if (
        message.run_id !== params.message.runId ||
        message.to_handle !== params.message.to ||
        message.type !== params.message.type
      ) {
        throw new OrchestrationError(
          'request_mismatch',
          `Federated relay message ${params.message.id} conflicts with an existing message.`
        )
      }
      if (message.type === 'question') {
        this.orchestration.remoteQuestions.registerFederatedQuestion({
          messageId: message.id,
          runId: params.message.runId,
          dispatchId: params.dispatchId
        })
      }
      let lifecycle:
        | WorkerReportSettlement
        | { action: 'rejected'; code: string; reason: string }
        | undefined
      if (params.lifecycle.kind === 'heartbeat' && !duplicate) {
        this.orchestration.dispatchCompletion.recordHeartbeat(
          params.dispatchId,
          params.lifecycle.at
        )
      } else if (params.lifecycle.kind === 'worker_report') {
        lifecycle = this.orchestration.workerReports.settleWorkerReportInTransaction({
          taskId: params.lifecycle.taskId,
          dispatchId: params.dispatchId,
          outcome: params.lifecycle.outcome,
          result: params.lifecycle.result,
          ...(ownsTurnFailure(params.lifecycle.result)
            ? { observation: workerReportObservation(message) }
            : {})
        })
        if (lifecycle.action === 'rejected' && !duplicate) {
          message = this.orchestration.inbox.convertLifecycleMessageToRejection(
            message.id,
            lifecycle.code,
            lifecycle.reason
          )!
        }
      } else if (params.lifecycle.kind === 'rejected') {
        lifecycle = {
          action: 'rejected',
          code: params.lifecycle.code,
          reason: params.lifecycle.reason
        }
        if (!duplicate) {
          message = this.orchestration.inbox.convertLifecycleMessageToRejection(
            message.id,
            params.lifecycle.code,
            params.lifecycle.reason
          )!
        }
      }
      if (!duplicate) {
        this.orchestration.federatedDispatches.setFederatedHomeImportSequence(
          params.dispatchId,
          params.sequence
        )
      }
      this.db.exec('COMMIT')
      if (progressUpdated) {
        this.orchestration.workerDockSources?.changedDispatchProgress(params.dispatchId)
      }
      return { message, duplicate, ...(lifecycle ? { lifecycle } : {}) }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
}
