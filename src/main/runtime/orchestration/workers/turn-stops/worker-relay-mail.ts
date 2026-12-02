import type { OrchestrationDb } from '../../db/orchestration-db'
import type {
  RemoteDispatchAttachmentRow,
  WorkerReportOutcome
} from '../../db/orchestration-records'
import { ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_PROTOCOL_VERSION } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { WorkerReportMail } from './worker-turn-stop-report'

/** Queues worker mail for its Run home, which imports it into the coordinator's Run and wakes it.
 *  With an `outcome` it is the worker's worker_done, which the Run home settles its Dispatch by. */
export function relayWorkerMail(
  db: OrchestrationDb,
  attachment: Pick<RemoteDispatchAttachmentRow, 'dispatch_id' | 'task_id'> &
    Partial<Pick<RemoteDispatchAttachmentRow, 'protocol_version'>>,
  mail: WorkerReportMail & {
    from: string
    body: string
    notice?: true
    outcome?: WorkerReportOutcome
  }
): true {
  const type = mail.outcome ? 'worker_done' : mail.notice ? 'status' : 'escalation'
  db.enqueueFederationRelay({
    dispatchId: attachment.dispatch_id,
    direction: 'to_home',
    kind: type,
    messageId: mail.id,
    payload: JSON.stringify({
      from: mail.from,
      subject: mail.subject,
      body: mail.body,
      type,
      priority: mail.notice ? 'normal' : 'high',
      threadId: null,
      // Relayed payloads travel as strings, as a worker's own `send` relays them.
      payload: JSON.stringify({
        taskId: attachment.task_id,
        ...mail.payload,
        ...(mail.outcome ? { outcome: mail.outcome } : {})
      })
    }),
    // A Run home too old to confirm settlement is trusted here, as a worker's own worker_done is.
    ...(mail.outcome &&
    (attachment.protocol_version ?? 0) <
      ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_PROTOCOL_VERSION
      ? { settleRemoteOutcome: mail.outcome }
      : {})
  })
  return true
}
