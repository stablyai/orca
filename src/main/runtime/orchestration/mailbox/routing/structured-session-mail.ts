import {
  isOrchestrationMessage,
  type AgentMessageSource
} from '#shared/agent-session/journal/agent-session-message-source'
import { errorMessage } from '#shared/errors/error-message'
import {
  OPERATOR_CLOSE_EXIT_CAUSE,
  type TerminalExitCause
} from '#shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { QueuedMessageOwed } from '../../../../native-chat/agent-session-journal/queued-messages/queued-message-consume-error'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { closedChatWorkersForSession } from '../../workers/lifecycle/chat-assignee'
import { observeChatWorkerWorking } from '../../workers/turn-stops/chat-worker-turn-stops'
import type { ChatWorkerModelWait } from '../../workers/turn-stops/chat-worker-model-wait'
import type { WorkerTurnStopReportDeps } from '../../workers/turn-stops/worker-turn-stop-report'
import type { RuntimeMessageWaiter } from '../runtime-message-waiters'
import type { OrchestrationStructuredMailboxPointerDelivery } from '../structured-pointer/structured-mailbox-pointer-delivery'
import { structuredSessionIdleEdgeMailboxes } from './structured-session-mail-target'

type StructuredSessionMailHost = {
  getPointerDelivery(): Pick<
    OrchestrationStructuredMailboxPointerDelivery<RuntimeMessageWaiter>,
    | 'onJournalActivity'
    | 'statusChanged'
    | 'forgetSession'
    | 'withdrawStale'
    | 'owedNow'
    | 'deliverRestoredForHandle'
  >
  getModelWait(): Pick<ChatWorkerModelWait, 'observe' | 'end'>
  /** Lets a bot chat's hung-turn watch see the edge. */
  botStatusChanged(sessionId: string, status: 'working' | 'attention' | 'idle' | null): void
  getTurnStopReportDeps(): WorkerTurnStopReportDeps
  getExistingDb(): OrchestrationDb | null
  deliverMailbox(mailbox: string): void
  failDispatchOnExit(handle: string, paneKey: string | null, cause: TerminalExitCause): void
  publishSleepingMail(scope?: { mailboxes: string[] }): void
}

/** Orchestration mail addressed to chats: retried, settled and withdrawn as their sessions change. */
export class StructuredSessionMail {
  constructor(private readonly host: StructuredSessionMailHost) {}

  /** The structured idle edge: any journal movement is a chance to redrive parked mail. */
  private onJournalActivity(sessionId: string): void {
    this.host.getPointerDelivery().onJournalActivity(sessionId)
  }

  /** Retry parked mail on working/idle edges; at idle re-derive owned mailboxes for workers and chats. */
  onStatus(summary: {
    sessionId: string
    status: 'working' | 'attention' | 'idle' | null
    commandOnly?: true
  }): void {
    // A repeat (a streamed revision republishes the same status) is nothing new to mail; what the
    // journal changes, the parked mail's own watch hears.
    const delivery = this.host.getPointerDelivery()
    const edge = summary.status === 'working' && summary.commandOnly ? 'command' : summary.status
    if (!delivery.statusChanged(summary.sessionId, edge)) {
      return
    }
    try {
      this.host.getModelWait().observe(summary.sessionId, summary.status)
      this.host.botStatusChanged(summary.sessionId, summary.status)
    } catch (error) {
      console.warn('[orchestration] chat model-wait watch failed', summary.sessionId, error)
    }
    if (summary.status === 'attention') {
      return
    }
    // Log failures without blocking the later first-turn workspace rename.
    try {
      if (summary.status === 'working') {
        if (!summary.commandOnly) {
          observeChatWorkerWorking(summary.sessionId, this.host.getTurnStopReportDeps())
        }
        // A working edge can follow a human answer, unblocking parked mail too.
        this.onJournalActivity(summary.sessionId)
        return
      }
      this.redrive(summary.sessionId)
    } catch (error) {
      console.warn('[orchestration] structured session mail redrive failed', {
        sessionId: summary.sessionId,
        error: errorMessage(error)
      })
    }
  }

  /** A chat's idle edge for its mail: parked mail retried, and the mailboxes it owns re-derived. */
  redrive(sessionId: string): void {
    this.onJournalActivity(sessionId)
    const openDb = () => this.host.getExistingDb()
    const deliver = (mailbox: string) => this.host.deliverMailbox(mailbox)
    structuredSessionIdleEdgeMailboxes(sessionId, openDb).forEach(deliver)
  }

  /** A closed chat ends its workers' Dispatches as a closed terminal does; /clear successors retain their work. */
  onTabHidden(sessionId: string): void {
    try {
      const db = this.host.getExistingDb()
      for (const worker of db ? closedChatWorkersForSession(sessionId, db) : []) {
        this.host.failDispatchOnExit(worker.handle, worker.paneKey, OPERATOR_CLOSE_EXIT_CAUSE)
      }
    } catch (error) {
      console.warn('[orchestration] settling a closed chat worker failed', {
        error: errorMessage(error)
      })
    }
  }

  /** Settlement drops anything parked for the session; nothing will ever redrive it again. */
  forget(sessionId: string): void {
    this.host.getPointerDelivery().forgetSession(sessionId)
    this.host.getModelWait().end(sessionId)
  }

  /** After a check, move, takeover or reset, delete the cards that would hand a chat mail it no
   *  longer owes. Visible cleanup only: it never holds up the action that called it. `mailboxes`:
   *  only those the action touched; without it, every mailbox (a reset, a store becoming readable). */
  withdrawStale(touched?: Iterable<string>): void {
    const mailboxes = touched && [...touched]
    this.host.publishSleepingMail(mailboxes ? { mailboxes } : undefined)
    this.host.getPointerDelivery().withdrawStale(mailboxes)
  }

  /** Resolves once the cards a chat still held of mail moved to another mailbox are settled, so mail
   *  they give back can be handed to its new owner. */
  async settleMoved(mailboxes: readonly string[]): Promise<void> {
    const delivery = this.host.getPointerDelivery()
    await Promise.all(mailboxes.map((mailbox) => delivery.deliverRestoredForHandle(mailbox)))
  }

  /** Read a mail or Task card's current custody without settling the card or its reservation. */
  owed(sessionId: string, from: AgentMessageSource, claimedDeliveryId?: string): QueuedMessageOwed {
    if (!isOrchestrationMessage(from)) {
      return 'owed'
    }
    let db: OrchestrationDb | null
    try {
      db = this.host.getExistingDb()
    } catch {
      return 'unavailable'
    }
    return this.host.getPointerDelivery().owedNow(sessionId, from, db, claimedDeliveryId)
  }
}
