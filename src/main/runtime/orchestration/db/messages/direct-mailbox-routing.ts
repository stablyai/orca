import { QUESTION_MAIL_SENDER } from '../../../../../shared/owner-inbox/owner-inbox-entry'
import type { MessageType } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { ORCHESTRATION_DELIVERY_BATCH_LIMIT, type MailboxRoutingPage } from './mailbox-routing-page'
import { noteRoutedMessagesToRunMailbox } from './run-mailbox-audience-cache'
import { activeDispatchOwnsAddressSql } from '../runs/run-coordinator-mail-routing'

export function hasUndeliveredDirectMessageForRun(
  this: OrchestrationDb,
  runId: string,
  directHandle: string
): boolean {
  return Boolean(
    this.db
      .prepare(
        `SELECT 1 FROM messages INDEXED BY idx_messages_undelivered_direct_run
         WHERE run_id = ? AND to_handle = ? AND read = 0 AND delivered_at IS NULL
           AND delivery_contract = 'current_delivery'
         LIMIT 1`
      )
      .get(runId, directHandle)
  )
}

export function getLatestUnreadDirectMessageSequenceForRun(
  this: OrchestrationDb,
  runId: string,
  directHandle: string
): number | undefined {
  const row = this.db
    .prepare(
      `SELECT sequence FROM messages
       WHERE run_id = ? AND to_handle = ? AND read = 0
         AND delivery_contract = 'current_delivery'
       ORDER BY sequence DESC LIMIT 1`
    )
    .get(runId, directHandle) as { sequence: number } | undefined
  return row?.sequence
}

// Transfer mailbox ownership without changing read or acknowledgment state.
export function routeDirectMessagePage(
  this: OrchestrationDb,
  mailboxHandle: string,
  runId: string,
  directHandle: string,
  throughSequence?: number,
  preserveActiveDispatchOwnership = false,
  /** Mail new to its new owner, so that owner is woken for it; an in-flight pointer keeps its stamps to settle. */
  freshDelivery = false
): MailboxRoutingPage {
  this.db.exec('BEGIN IMMEDIATE')
  try {
    const throughClause = throughSequence === undefined ? '' : ' AND sequence <= ?'
    const dispatchOwnershipClause = preserveActiveDispatchOwnership
      ? ` AND NOT ${activeDispatchOwnsAddressSql('messages.run_id', 'messages.to_handle')}`
      : ''
    const params: (string | number)[] = [runId, directHandle]
    if (throughSequence !== undefined) {
      params.push(throughSequence)
    }
    params.push(ORCHESTRATION_DELIVERY_BATCH_LIMIT + 1)
    const rows = this.db
      .prepare(
        `SELECT id, type FROM messages
         WHERE run_id = ? AND to_handle = ? AND read = 0
           AND delivery_contract = 'current_delivery'${throughClause}${dispatchOwnershipClause}
         ORDER BY sequence LIMIT ?`
      )
      .all(...params) as { id: string; type: MessageType }[]
    const page = rows.slice(0, ORCHESTRATION_DELIVERY_BATCH_LIMIT)
    if (page.length === 0) {
      this.db.exec('COMMIT')
      return { routedCount: 0, hasMore: false, types: [] }
    }
    const placeholders = page.map(() => '?').join(',')
    const result = this.db
      .prepare(
        `UPDATE messages INDEXED BY idx_messages_id SET to_handle = ?
         WHERE run_id = ? AND to_handle = ? AND read = 0
           AND delivery_contract = 'current_delivery' AND id IN (${placeholders})`
      )
      .run(mailboxHandle, runId, directHandle, ...page.map((row) => row.id))
    if (freshDelivery) {
      this.db
        .prepare(
          `UPDATE messages INDEXED BY idx_messages_id
              SET delivered_at = NULL, pointer_pty_id = NULL, pointer_process_incarnation = NULL
            WHERE id IN (${placeholders}) AND pointer_enter_pending = 0`
        )
        .run(...page.map((row) => row.id))
    }
    this.db.exec('COMMIT')
    noteRoutedMessagesToRunMailbox(
      this,
      mailboxHandle,
      page.map((row) => row.id)
    )
    return {
      routedCount: Number(result.changes),
      hasMore: rows.length > ORCHESTRATION_DELIVERY_BATCH_LIMIT,
      types: [...new Set(page.map((row) => row.type))]
    }
  } catch (error) {
    this.db.exec('ROLLBACK')
    throw error
  }
}

export function routeUnreadDirectMessagesToRunMailbox(
  this: OrchestrationDb,
  runId: string,
  directHandle: string,
  throughSequence?: number
): MailboxRoutingPage {
  return this.routeDirectMessagePage(`run:${runId}`, runId, directHandle, throughSequence, true)
}

export function routeUnreadDirectMessagesToDispatchMailbox(
  this: OrchestrationDb,
  dispatchId: string,
  runId: string,
  directHandle: string,
  throughSequence?: number,
  freshDelivery = false
): MailboxRoutingPage {
  return this.routeDirectMessagePage(
    `dispatch:${dispatchId}`,
    runId,
    directHandle,
    throughSequence,
    false,
    freshDelivery
  )
}

export function routeUnreadDispatchMailboxToRunMailbox(
  this: OrchestrationDb,
  dispatchId: string,
  runId: string,
  throughSequence?: number
): MailboxRoutingPage {
  const dispatchMailbox = `dispatch:${dispatchId}`
  this.db.exec('BEGIN IMMEDIATE')
  try {
    const throughClause = throughSequence === undefined ? '' : ' AND sequence <= ?'
    const params: (string | number)[] = [runId, dispatchMailbox]
    if (throughSequence !== undefined) {
      params.push(throughSequence)
    }
    params.push(ORCHESTRATION_DELIVERY_BATCH_LIMIT + 1)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query selects exactly these two columns.
    const rows = this.db
      .prepare(
        `SELECT id, type FROM messages INDEXED BY idx_messages_unread_current_inbox
         WHERE run_id = ? AND to_handle = ? AND read = 0
           AND delivery_contract = 'current_delivery'${throughClause}
           AND from_handle <> '${QUESTION_MAIL_SENDER}'
         ORDER BY sequence LIMIT ?`
      )
      .all(...params) as { id: string; type: MessageType }[]
    const page = rows.slice(0, ORCHESTRATION_DELIVERY_BATCH_LIMIT)
    if (page.length === 0) {
      this.db.exec('COMMIT')
      return { routedCount: 0, hasMore: false, types: [] }
    }
    const placeholders = page.map(() => '?').join(',')
    const result = this.db
      .prepare(
        `UPDATE messages INDEXED BY idx_messages_id SET to_handle = ?
         WHERE run_id = ? AND to_handle = ? AND read = 0
           AND delivery_contract = 'current_delivery'
           AND id IN (${placeholders})`
      )
      .run(`run:${runId}`, runId, dispatchMailbox, ...page.map((row) => row.id))
    this.db.exec('COMMIT')
    noteRoutedMessagesToRunMailbox(
      this,
      `run:${runId}`,
      page.map((row) => row.id)
    )
    return {
      routedCount: Number(result.changes),
      hasMore: rows.length > ORCHESTRATION_DELIVERY_BATCH_LIMIT,
      types: [...new Set(page.map((row) => row.type))]
    }
  } catch (error) {
    this.db.exec('ROLLBACK')
    throw error
  }
}

export function getLatestUnreadMessageSequence(
  this: OrchestrationDb,
  mailboxHandle: string
): number | undefined {
  const row = this.db
    .prepare(
      `SELECT sequence FROM messages INDEXED BY idx_messages_unread_current_inbox
       WHERE to_handle = ? AND read = 0 AND delivery_contract = 'current_delivery'
       ORDER BY sequence DESC LIMIT 1`
    )
    .get(mailboxHandle) as { sequence: number } | undefined
  return row?.sequence
}

export type DirectMailboxRoutingMethods = {
  hasUndeliveredDirectMessageForRun: typeof hasUndeliveredDirectMessageForRun
  getLatestUnreadDirectMessageSequenceForRun: typeof getLatestUnreadDirectMessageSequenceForRun
  routeDirectMessagePage: typeof routeDirectMessagePage
  routeUnreadDirectMessagesToRunMailbox: typeof routeUnreadDirectMessagesToRunMailbox
  routeUnreadDirectMessagesToDispatchMailbox: typeof routeUnreadDirectMessagesToDispatchMailbox
  routeUnreadDispatchMailboxToRunMailbox: typeof routeUnreadDispatchMailboxToRunMailbox
  getLatestUnreadMessageSequence: typeof getLatestUnreadMessageSequence
}

export function attachDirectMailboxRouting(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    hasUndeliveredDirectMessageForRun,
    getLatestUnreadDirectMessageSequenceForRun,
    routeDirectMessagePage,
    routeUnreadDirectMessagesToRunMailbox,
    routeUnreadDirectMessagesToDispatchMailbox,
    routeUnreadDispatchMailboxToRunMailbox,
    getLatestUnreadMessageSequence
  })
}
