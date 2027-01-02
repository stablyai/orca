import type { OrchestrationDb } from '../../db/orchestration-db'
import type { RemoteDispatchAttachmentRow } from '../../db/orchestration-records'
import { recordWorkerMailCutoff } from '../../db/messages/worker-mail-cutoff'
import { stringifyRedactedPayload } from '../../terminal-authority/views/worker-terminal-redaction'
import type {
  WorkerReportMail,
  WorkerTurnStop,
  WorkerTurnStopReportDeps
} from './worker-turn-stop-report'
import { describeStop } from './worker-turn-stop-wording'

/** The Run home imports relayed worker mail into the coordinator's Run and wakes it. The queued
 *  item outlives a crash, and the stable id makes a repeat a no-op here and at the home. */
export function relayWorkerReport(
  db: OrchestrationDb,
  attachment: Pick<RemoteDispatchAttachmentRow, 'dispatch_id' | 'task_id'>,
  stop: WorkerTurnStop,
  { id, subject, payload }: WorkerReportMail,
  deps: WorkerTurnStopReportDeps,
  onInserted: (sequence: number) => void
): true {
  const body = describeStop(stop, {
    task: attachment.task_id,
    taskId: attachment.task_id,
    dispatchId: attachment.dispatch_id,
    coordinatorApprovals: deps.coordinatorApprovals?.() === true
  })
  return relayWorkerMail(db, attachment, {
    id,
    from: stop.from,
    subject,
    body,
    payload,
    onInserted,
    ...(stop.requestError?.autoContinued ? { notice: true as const } : {})
  })
}

/** Queues worker mail for its Run home, which imports it into the coordinator's Run and wakes it. */
export function relayWorkerMail(
  db: OrchestrationDb,
  attachment: Pick<RemoteDispatchAttachmentRow, 'dispatch_id' | 'task_id'>,
  mail: WorkerReportMail & {
    from: string
    body: string
    notice?: true
    onInserted?: (sequence: number) => void
  }
): true {
  db.relayQueue.enqueueFederationRelay({
    dispatchId: attachment.dispatch_id,
    direction: 'to_home',
    kind: 'escalation',
    messageId: mail.id,
    onInserted: mail.onInserted,
    payload: stringifyRedactedPayload({
      from: mail.from,
      subject: mail.subject,
      body: mail.body,
      type: mail.notice ? 'status' : 'escalation',
      priority: mail.notice ? 'normal' : 'high',
      threadId: null,
      // Relayed payloads travel as strings, as a worker's own `send` relays them.
      payload: stringifyRedactedPayload({ taskId: attachment.task_id, ...mail.payload })
    })
  })
  return true
}

export function recordRemoteQuotaReceipt(
  db: OrchestrationDb,
  dispatchId: string,
  stop: WorkerTurnStop,
  id: string,
  sequence: number
): void {
  const error = stop.requestError
  const { sessionId, requestId } = error?.facts ?? {}
  if (
    error?.kind === 'usageLimitReached' &&
    (error.usageLimit?.continues || error.usageLimit?.mayContinue) &&
    typeof sessionId === 'string' &&
    typeof requestId === 'string'
  ) {
    recordWorkerMailCutoff(db, dispatchId, {
      id,
      sequence,
      remoteQuota: { sessionId, requestId, from: stop.from }
    })
  }
}
