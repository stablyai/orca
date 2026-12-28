import { OrchestrationStore } from '../orchestration-store'
import type { MessageType, MessageRow, RunRow, DeliveryRow } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import { refusePipelineMailboxConsumer } from '../../pipelines/pipeline-mailbox-owner'
import { exposeMessageListTimestamps } from '../utc-timestamp'
import type { MailboxDeliveryBatch } from '../messages/role-mailbox-delivery'
import type { MailTaker } from '../messages/mail-taker'
import { MAIL_PRIORITY_ORDER_SQL } from '../messages/message-priority-order'
import { MESSAGE_COLUMN_LIST } from '../row-column-lists'

export class RunDeliveryStore extends OrchestrationStore {
  requireCurrentConsumer(runId: string, consumerGeneration: number): RunRow {
    const run = this.orchestration.runs.getRunRaw(runId)
    refusePipelineMailboxConsumer(run)
    if (!run || run.legacy === 1 || run.consumer_generation !== consumerGeneration) {
      throw new OrchestrationError(
        'consumer_fenced',
        `Another session now coordinates Run ${runId}; stop reading this mailbox.`
      )
    }
    return run
  }

  getOrCreateRunDelivery(params: {
    runId: string
    consumerGeneration: number
    limit?: number
    wakeTypes?: MessageType[]
  }): { delivery: DeliveryRow; messages: MessageRow[]; replayed: boolean } | undefined {
    return this.orchestration.mailboxDeliveries.getOrCreateMailboxDelivery({
      runId: params.runId,
      mailboxHandle: `run:${params.runId}`,
      consumerGeneration: params.consumerGeneration,
      limit: params.limit,
      wakeTypes: params.wakeTypes
    })
  }

  takeRunDelivery(params: {
    runId: string
    consumerGeneration: number
    wakeTypes?: MessageType[]
    recordTaken?: (batch: MailboxDeliveryBatch) => void
    taker: MailTaker
  }): MailboxDeliveryBatch | undefined {
    return this.orchestration.mailboxDeliveries.takeMailboxDelivery({
      ...params,
      mailboxHandle: `run:${params.runId}`
    })
  }

  acknowledgeRunDelivery(params: {
    runId: string
    consumerGeneration: number
    deliveryId: string
    taker: MailTaker
  }): { delivery: DeliveryRow; duplicate: boolean } {
    return this.orchestration.mailboxDeliveries.acknowledgeMailboxDelivery({
      runId: params.runId,
      mailboxHandle: `run:${params.runId}`,
      consumerGeneration: params.consumerGeneration,
      deliveryId: params.deliveryId,
      taker: params.taker
    })
  }

  getRunMailboxHistory(runId: string, limit = 100, types?: MessageType[]): MessageRow[] {
    const address = `run:${runId}`
    // SQLite treats negative LIMIT as unbounded; clamp it to avoid dumping the mailbox.
    const rowLimit = Math.max(1, Math.floor(limit))
    if (types && types.length > 0) {
      const placeholders = types.map(() => '?').join(',')
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MESSAGE_COLUMN_LIST names every MessageRow column.
      const rows = this.db
        .prepare(
          `SELECT ${MESSAGE_COLUMN_LIST} FROM messages WHERE run_id = ? AND to_handle = ?
         AND type IN (${placeholders}) ORDER BY sequence DESC LIMIT ?`
        )
        .all(runId, address, ...types, rowLimit) as MessageRow[]
      return exposeMessageListTimestamps(rows)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MESSAGE_COLUMN_LIST names every MessageRow column.
    const rows = this.db
      .prepare(
        `SELECT ${MESSAGE_COLUMN_LIST} FROM messages WHERE run_id = ? AND to_handle = ?
       ORDER BY sequence DESC LIMIT ?`
      )
      .all(runId, address, rowLimit) as MessageRow[]
    return exposeMessageListTimestamps(rows)
  }

  getUnreadRunMailbox(runId: string, limit = 100, types?: MessageType[]): MessageRow[] {
    const address = `run:${runId}`
    const conditions = [
      'run_id = ?',
      'to_handle = ?',
      'read = 0',
      "delivery_contract = 'current_delivery'"
    ]
    const params: (string | number)[] = [runId, address]
    if (types?.length) {
      conditions.push(`type IN (${types.map(() => '?').join(',')})`)
      params.push(...types)
    }
    const index = types?.length
      ? 'idx_messages_unread_current_run_type'
      : 'idx_messages_unread_priority'
    params.push(Math.max(1, Math.floor(limit)))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MESSAGE_COLUMN_LIST names every MessageRow column.
    const rows = this.db
      .prepare(
        `SELECT ${MESSAGE_COLUMN_LIST} FROM messages INDEXED BY ${index} WHERE ${conditions.join(' AND ')}
       ORDER BY ${MAIL_PRIORITY_ORDER_SQL} LIMIT ?`
      )
      .all(...params) as MessageRow[]
    // Priority picks the batch; within it, a later message supersedes an earlier one.
    return exposeMessageListTimestamps(rows.toSorted((a, b) => a.sequence - b.sequence))
  }

  hasOutstandingRunDelivery(runId: string): boolean {
    return this.orchestration.mailboxDeliveries.hasOutstandingMailboxDelivery(`run:${runId}`)
  }
}
