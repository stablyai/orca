import { OrchestrationStore } from '../orchestration-store'
import { noteQuestionEdge } from './question-edges'
import {
  finalizeMailboxDelivery,
  markDeliveryAcknowledged,
  requireDeliveryRaw
} from './mailbox-delivery-finalization'
import type { DeliveryRow, MessageRow, MessageType } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import { generateId } from '../generated-id'
import type { OrchestrationDb } from '../orchestration-db'
import { exposeDeliveryTimestamps, exposeMessageListTimestamps } from '../utc-timestamp'
import { requireMailboxConsumer } from './mailbox-consumer'
import { ORCHESTRATION_DELIVERY_BATCH_LIMIT } from './mailbox-routing-page'
import type { OrchestrationMessageSummary } from '#shared/orchestration/mailbox/orchestration-check-output'
import { DELIVERY_COLUMN_LIST, MESSAGE_COLUMN_LIST } from '../row-column-lists'
import { fitMailBatch } from './mail-batch-size'
import type { MailTaker } from './mail-taker'
import {
  selectUnfilteredMailboxMessageIds,
  type AudienceDeliverySelection
} from './role-mailbox-filtered-selection'

// Repeats the outstanding index predicate; empty handles predate mailboxes.
const OUTSTANDING_IN_MAILBOX = "mailbox_handle = ? AND mailbox_handle != ''"

export type MailboxDeliveryParams = {
  runId: string
  mailboxHandle: string
  consumerGeneration: number
  consumerSource?: 'dispatch' | 'attachment'
  limit?: number
  wakeTypes?: MessageType[]
  /** Optional synchronous audience filter for replayed deliveries. */
  filterMessages?: (messages: readonly MessageRow[]) => MessageRow[]
  /** Optional synchronous audience-scoped selector for new deliveries; avoids copying message bodies. */
  selectMessageIds?: (limit: number, wakeTypes?: MessageType[]) => AudienceDeliverySelection
  /** Distinguishes wake claim keys when a mailbox is read under an audience scope. */
  audienceScope?: string
}

export type MailboxDeliveryBatch = {
  delivery: DeliveryRow
  messages: MessageRow[]
  replayed: boolean
  /** Set by audience-scoped selection so `next` avoids a second backlog scan. */
  hasMoreAudienceUnread?: boolean
  finalResponse?: {
    runId: string
    dispatchId?: string
    deliveryId: string | null
    messages: OrchestrationMessageSummary[]
    count: number
    replayed: boolean
    deliveryAcknowledged?: boolean
    acknowledged: string | null
    timedOut: boolean
    cancelled: boolean
    connectionLost: boolean
    formatted?: string
    next?: string
  }
}

function selectMailboxDelivery(
  db: OrchestrationDb,
  params: MailboxDeliveryParams
): MailboxDeliveryBatch | undefined {
  const limit = Math.min(
    Math.max(params.limit ?? ORCHESTRATION_DELIVERY_BATCH_LIMIT, 1),
    ORCHESTRATION_DELIVERY_BATCH_LIMIT
  )
  const outstanding = db.db
    .prepare(`SELECT id FROM outstanding_deliveries WHERE ${OUTSTANDING_IN_MAILBOX}`)
    .get(params.mailboxHandle)
  let incompatibleOutstandingId: string | undefined
  if (typeof outstanding?.id === 'string') {
    const existing = requireDeliveryRaw(db, outstanding.id)
    if (existing.consumer_generation !== params.consumerGeneration) {
      throw new OrchestrationError(
        'consumer_fenced',
        'This mailbox Delivery belongs to a fenced consumer generation.'
      )
    }
    const raw = db.mailboxDeliveries.getDeliveryMessages(existing)
    const messages = params.filterMessages ? params.filterMessages(raw) : raw
    if (!params.filterMessages || messages.length > 0) {
      // One an older version left unfinished can be longer than a batch is now.
      return {
        delivery: exposeDeliveryTimestamps(existing),
        messages: fitMailBatch(messages, [], params.wakeTypes),
        replayed: true
      }
    }
    // Cross-audience outstanding delivery: only fence it if this turn has matching mail to take.
    incompatibleOutstandingId = existing.id
  }
  const selection = db.mailboxDeliveries.selectWaitingMessageIds(params, limit)
  if (selection.messageIds.length === 0) {
    return undefined
  }
  const waiting = db.mailboxDeliveries.getDeliveryMessages({
    message_ids: JSON.stringify(selection.messageIds)
  })
  const messages = fitMailBatch(waiting, [], params.wakeTypes)
  if (incompatibleOutstandingId) {
    db.db
      .prepare("UPDATE deliveries SET status = 'fenced' WHERE id = ? AND status = 'outstanding'")
      .run(incompatibleOutstandingId)
  }
  const deliveryId = generateId('delivery')
  db.db
    .prepare(
      `INSERT INTO deliveries (
         id, run_id, mailbox_handle, consumer_generation, message_ids
       ) VALUES (?, ?, ?, ?, ?)`
    )
    .run(
      deliveryId,
      params.runId,
      params.mailboxHandle,
      params.consumerGeneration,
      JSON.stringify(messages.map(({ id }) => id))
    )
  return {
    delivery: exposeDeliveryTimestamps(requireDeliveryRaw(db, deliveryId)),
    messages,
    replayed: false,
    ...(selection.hasMore !== undefined
      ? { hasMoreAudienceUnread: selection.hasMore || messages.length < waiting.length }
      : {})
  }
}

export function staleDelivery(db: OrchestrationDb, deliveryId: string): OrchestrationError {
  return new OrchestrationError(
    'stale_delivery',
    !db.mailboxDeliveries.getDeliveryRaw(deliveryId) && db.inbox.getMessageById(deliveryId)
      ? `${deliveryId} is a message id, not a delivery id. Acknowledge the batch with the deliveryId field from the check response; process the entire batch before acknowledging.`
      : `Delivery ${deliveryId} does not belong to this mailbox. --ack requires a delivery_* ID returned by orchestration check; process the entire batch before acknowledging.`
  )
}

export class MailboxDeliveryStore extends OrchestrationStore {
  getDeliveryRaw(id: string): DeliveryRow | undefined {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the column list names every column of the row type, and a missing one fails compilation.
    return this.db
      .prepare(`SELECT ${DELIVERY_COLUMN_LIST} FROM deliveries WHERE id = ?`)
      .get(id) as DeliveryRow | undefined
  }

  getDeliveryMessages(delivery: Pick<DeliveryRow, 'message_ids'>): MessageRow[] {
    const ids = JSON.parse(delivery.message_ids) as string[]
    if (ids.length === 0) {
      return []
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MESSAGE_COLUMN_LIST names every MessageRow column.
    const rows = this.db
      .prepare(
        `SELECT ${MESSAGE_COLUMN_LIST} FROM messages WHERE id IN (${ids.map(() => '?').join(',')})`
      )
      .all(...ids) as MessageRow[]
    const byId = new Map(rows.map((row) => [row.id, row]))
    return exposeMessageListTimestamps(
      ids.map((id) => byId.get(id)).filter((row): row is MessageRow => row !== undefined)
    )
  }

  selectWaitingMessageIds(
    params: MailboxDeliveryParams,
    limit: number
  ): { messageIds: string[]; hasMore: boolean | undefined } {
    return params.selectMessageIds
      ? params.selectMessageIds(limit, params.wakeTypes)
      : {
          messageIds: selectUnfilteredMailboxMessageIds(this.orchestration, params, limit),
          hasMore: undefined
        }
  }

  getOrCreateMailboxDelivery(params: MailboxDeliveryParams): MailboxDeliveryBatch | undefined {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      requireMailboxConsumer(this.orchestration, params)
      const batch = selectMailboxDelivery(this.orchestration, params)
      this.db.exec('COMMIT')
      return batch
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  // A consuming read hands over its batch and records the caller's receipt in the same commit.
  takeMailboxDelivery(
    params: MailboxDeliveryParams & {
      recordTaken?: (batch: MailboxDeliveryBatch) => void
      /** Who this read hands its questions to. */
      taker: MailTaker
    }
  ): MailboxDeliveryBatch | undefined {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      requireMailboxConsumer(this.orchestration, params)
      const claim = selectMailboxDelivery(this.orchestration, params)
      const batch =
        claim && this.finalizeMailboxDelivery({ ...params, claim, messages: claim.messages })
      if (batch) {
        params.recordTaken?.(batch)
      }
      this.db.exec('COMMIT')
      return batch
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  acknowledgeMailboxDelivery(params: {
    runId: string
    mailboxHandle: string
    consumerGeneration: number
    consumerSource?: 'dispatch' | 'attachment'
    deliveryId: string
    /** Who this acknowledgement hands its questions to. */
    taker: MailTaker
  }): { delivery: DeliveryRow; duplicate: boolean } {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      requireMailboxConsumer(this.orchestration, params)
      const delivery = this.getDeliveryRaw(params.deliveryId)
      if (
        !delivery ||
        delivery.run_id !== params.runId ||
        delivery.mailbox_handle !== params.mailboxHandle
      ) {
        throw staleDelivery(this.orchestration, params.deliveryId)
      }
      if (
        delivery.consumer_generation !== params.consumerGeneration ||
        delivery.status === 'fenced'
      ) {
        throw new OrchestrationError(
          'consumer_fenced',
          'This mailbox Delivery belongs to a fenced consumer generation.'
        )
      }
      if (delivery.status === 'acknowledged') {
        this.db.exec('COMMIT')
        return { delivery: exposeDeliveryTimestamps(delivery), duplicate: true }
      }
      const acknowledged = markDeliveryAcknowledged(this.orchestration, delivery, params.taker)
      this.db.exec('COMMIT')
      return { delivery: exposeDeliveryTimestamps(acknowledged), duplicate: false }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  hasOutstandingMailboxDelivery(mailboxHandle: string): boolean {
    return Boolean(
      this.db
        .prepare(`SELECT 1 FROM outstanding_deliveries WHERE ${OUTSTANDING_IN_MAILBOX} LIMIT 1`)
        .get(mailboxHandle)
    )
  }

  getOutstandingMailboxDelivery(
    mailboxHandle: string
  ): { id: string; messageIds: string[] } | undefined {
    const row = this.db
      .prepare(
        `SELECT id, message_ids FROM outstanding_deliveries WHERE ${OUTSTANDING_IN_MAILBOX} LIMIT 1`
      )
      .get(mailboxHandle)
    if (typeof row?.id !== 'string' || typeof row.message_ids !== 'string') {
      return undefined
    }
    const messageIds: unknown = JSON.parse(row.message_ids)
    return Array.isArray(messageIds) &&
      messageIds.every((id): id is string => typeof id === 'string')
      ? { id: row.id, messageIds }
      : undefined
  }

  fenceUnacknowledgedMailboxDeliveries(mailboxHandle: string): void {
    this.db
      .prepare(
        `UPDATE deliveries SET status = 'fenced' WHERE ${OUTSTANDING_IN_MAILBOX} AND status = 'outstanding'`
      )
      .run(mailboxHandle)
    // Who reads this mailbox changed: a question its mail held for the old reader is decided again.
    noteQuestionEdge({ kind: 'mailbox', mailbox: mailboxHandle })
  }

  finalizeMailboxDelivery(
    params: MailboxDeliveryParams & {
      claim: MailboxDeliveryBatch
      messages: MessageRow[]
      /** Who this read hands its questions to. */
      taker: MailTaker
    }
  ): MailboxDeliveryBatch | undefined {
    const batch = finalizeMailboxDelivery(this.orchestration, params)
    if (batch && batch.messages.length > 0) {
      // What this read leaves waiting needs a notice of its own, even if an earlier one counted it.
      const { messageIds } = this.selectWaitingMessageIds(
        { ...params, wakeTypes: undefined },
        ORCHESTRATION_DELIVERY_BATCH_LIMIT
      )
      this.orchestration.inbox.markUnheldAsUndelivered(messageIds)
    }
    return batch
  }
}
