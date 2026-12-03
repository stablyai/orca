import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { MessageRow, MessageType } from '../../../../orchestration/db/orchestration-records'
import {
  loadMailboxMessagesByIds,
  selectUnfilteredMailboxMessageIds
} from '../../../../orchestration/db/messages/role-mailbox-filtered-selection'
import {
  serializedByteLength,
  workerLifecycleMailMessage,
  WORKER_LIFECYCLE_RESPONSE_BYTES
} from '../../../../../../shared/orchestration/mailbox/worker-lifecycle-response-bounds'

export function selectWorkerLifecycleMail(
  db: OrchestrationDb,
  mailbox: { runId: string; mailboxHandle: string; wakeTypes?: MessageType[] },
  limit: number
) {
  const ids = selectUnfilteredMailboxMessageIds(db, mailbox, limit)
  const messages = loadMailboxMessagesByIds(db, ids)
  const selected = fitWorkerLifecycleMail(messages).map((message) => message.id)
  return { messageIds: selected, hasMore: selected.length < ids.length || ids.length === limit }
}

export function fitWorkerLifecycleMail(messages: readonly MessageRow[]): MessageRow[] {
  const selected: MessageRow[] = []
  let bytes = 1024
  for (const message of messages) {
    const size = serializedByteLength(workerLifecycleMailMessage(message)) + 1
    if (bytes + size > WORKER_LIFECYCLE_RESPONSE_BYTES) {
      break
    }
    bytes += size
    selected.push(message)
  }
  return selected
}
