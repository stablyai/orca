import { QUESTION_MAIL_SENDER } from '#shared/owner-messages/owner-message'
import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import { OrchestrationStore } from '../orchestration-store'
import type { MessageType } from '../orchestration-records'
import { ORCHESTRATION_DELIVERY_BATCH_LIMIT, type MailboxRoutingPage } from './mailbox-routing-page'
import { noteRoutedMessagesToRunMailbox } from './run-mailbox-audience-cache'
import { activeDispatchOwnsAddressSql } from '../runs/run-coordinator-mail-routing'

export class DirectMailStore extends OrchestrationStore {
  hasUndeliveredDirectMessageForRun(runId: string, directHandle: string): boolean {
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

  getLatestUnreadDirectMessageSequenceForRun(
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

  /** An owner's answer follows the agent that asked: filed under the Run the agent reads now, whichever Run it
   *  asked in, so that Run's routing takes it, wakes the agent and shows it. A chat needs none of it: its own
   *  address is delivered as a card, which must keep the Run it was sent with to count as read. */
  fileOwnerAnswersUnderRun(runId: string, directHandle: string): void {
    if (
      directHandle.startsWith(ORCA_SESSION_ADDRESS_PREFIX) ||
      isStructuredWorkerHandle(directHandle)
    ) {
      return
    }
    const waiting = `to_handle = ? AND read = 0 AND delivery_contract = 'current_delivery'
         AND from_handle = '${QUESTION_MAIL_SENDER}' AND run_id <> ?`
    // Read first: this runs on every delivery check, and a write takes the database's lock.
    if (
      !this.db.prepare(`SELECT 1 FROM messages WHERE ${waiting} LIMIT 1`).get(directHandle, runId)
    ) {
      return
    }
    this.db
      .prepare(
        `UPDATE messages SET run_id = ?, delivered_at = NULL, pointer_enter_pending = 0,
           pointer_pty_id = NULL, pointer_process_incarnation = NULL
         WHERE ${waiting}`
      )
      .run(runId, directHandle, runId)
  }

  // Transfer mailbox ownership without changing read or acknowledgment state.
  routeDirectMessagePage(
    mailboxHandle: string,
    runId: string,
    directHandle: string,
    throughSequence?: number,
    preserveActiveDispatchOwnership = false,
    /** Mail new to its new owner, so that owner is woken for it; an in-flight pointer keeps its stamps to settle. */
    freshDelivery = false
  ): MailboxRoutingPage {
    return this.notifyCrewAfter('routeDirectMessagePage', mailboxHandle, () => {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        const throughClause = throughSequence === undefined ? '' : ' AND sequence <= ?'
        const dispatchOwnershipClause = preserveActiveDispatchOwnership
          ? ` AND (from_handle = '${QUESTION_MAIL_SENDER}'
             OR NOT ${activeDispatchOwnsAddressSql('messages.run_id', 'messages.to_handle')})`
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
          this.orchestration,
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
    })
  }

  routeUnreadDirectMessagesToRunMailbox(
    runId: string,
    directHandle: string,
    throughSequence?: number
  ): MailboxRoutingPage {
    return this.routeDirectMessagePage(`run:${runId}`, runId, directHandle, throughSequence, true)
  }

  routeUnreadDirectMessagesToDispatchMailbox(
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

  routeUnreadDispatchMailboxToRunMailbox(
    dispatchId: string,
    runId: string,
    throughSequence?: number
  ): MailboxRoutingPage {
    return this.notifyCrewAfter('routeUnreadDispatchMailboxToRunMailbox', dispatchId, () => {
      const dispatchMailbox = `dispatch:${dispatchId}`
      this.db.exec('BEGIN IMMEDIATE')
      try {
        const throughClause = throughSequence === undefined ? '' : ' AND sequence <= ?'
        const params: (string | number)[] = [runId, dispatchMailbox]
        if (throughSequence !== undefined) {
          params.push(throughSequence)
        }
        params.push(ORCHESTRATION_DELIVERY_BATCH_LIMIT + 1)
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly these two messages columns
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
          this.orchestration,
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
    })
  }

  getLatestUnreadMessageSequence(mailboxHandle: string): number | undefined {
    const row = this.db
      .prepare(
        `SELECT sequence FROM messages INDEXED BY idx_messages_unread_current_inbox
       WHERE to_handle = ? AND read = 0 AND delivery_contract = 'current_delivery'
       ORDER BY sequence DESC LIMIT 1`
      )
      .get(mailboxHandle) as { sequence: number } | undefined
    return row?.sequence
  }
}
