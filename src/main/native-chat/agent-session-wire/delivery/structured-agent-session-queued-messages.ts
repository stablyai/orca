import { randomUUID } from 'node:crypto'
import { QueuedMessageAdmissionUnavailableError } from '../../agent-session-journal/queued-messages/queued-message-consume-error'
import { createStructuredAgentSessionOperationId } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import type { JournalOperationReceipt } from '../../agent-session-journal/writing/journal-row-writer'
import type {
  JournalAutomaticAdmit,
  JournalAutomaticSelection
} from '../../agent-session-journal/journal-automatic-submission'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import { restoreJournalSqlFailure } from '../../agent-session-journal/journal-sql-failure'
import { AgentSessionJournalError } from '../../agent-session-journal/writing/journal-write-guards'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { QUEUED_MESSAGE_PAUSED_SEND_FAILED } from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import { BotFailureError } from '../../../../shared/bots/bot-failure-copy'
import { admitQueuedMessage } from './structured-agent-session-queued-mail'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
export { maybeQueueStructuredAgentSessionSend } from './structured-agent-session-send-admission'

export type QueuedMessageDrainDeps = {
  reserveChat?: (id: string) => (() => void) | null
  waitForSwitch?: (id: string) => Promise<void>
  assertQueuedMessageAllowed?: (sessionId: string, messageId: string) => void
  getRecord: (sessionId: string) => AgentSessionRecord | null
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  conversationFence: (sessionId: string) => number
  owedWork?: (sessionId: string) => Promise<boolean>
  captureSelection: (
    sessionId: string,
    journal: SqlAgentSessionJournal
  ) => Promise<JournalAutomaticSelection>
  wakeDelivery: (sessionId: string) => void
  /** The daemon still holds this chat's agent from the last run; its attach writes and wakes the drain. */
  keptAgentPending?: (sessionId: string) => Promise<boolean>
  submissionReceipt?: (sessionId: string) => JournalOperationReceipt
  queuedAgentMessageOwed?: StructuredAgentSessionHostDeps['queuedAgentMessageOwed']
  onMessageAdmitted?: StructuredAgentSessionHostDeps['onMessageAdmitted']
  /** Unreleased, claimed picks are ignored, so gate-off dispatch stays exactly as before. */
  isProviderSwitchReleased?: () => boolean
  logger: StructuredAgentSessionLogger
}

/** Re-derive gates per serialized step; consume at most one draft, whose submission gates the next. */
export class StructuredAgentSessionQueuedMessageDrain {
  private readonly scheduled = new Map<string, Promise<void>>()

  completion(sessionId: string) {
    return this.scheduled.get(sessionId)
  }
  private readonly retries = new WeakMap<
    StructuredAgentSessionHostSession,
    { delay: number; timer: NodeJS.Timeout }
  >()
  private disposed = false

  constructor(private readonly deps: QueuedMessageDrainDeps) {}

  /** Quit checks disposal before the step and append so cards remain recoverable without new handoffs. */
  dispose(): void {
    this.disposed = true
  }

  schedule(sessionId: string): void {
    const journal = this.disposed ? undefined : this.deps.sessions.get(sessionId)?.journal
    if (!journal) {
      return
    }
    if (journal.queuedMessages.waitingCount() === 0 && journal.reopenFloor() === null) {
      return
    }
    if (this.scheduled.has(sessionId)) {
      return
    }
    let deferred: Promise<void> | undefined
    const { promise: completion, resolve } = Promise.withResolvers<void>()
    this.scheduled.set(sessionId, completion)
    void this.deps
      .serialize(sessionId, () => {
        const leave = this.deps.reserveChat?.(sessionId)
        if (leave === null && this.deps.waitForSwitch) {
          // Give the session lane back to the switch. Keep this wake coalesced until release.
          deferred = this.deps.waitForSwitch(sessionId).then(() => {
            this.scheduled.delete(sessionId)
            this.schedule(sessionId)
            return this.completion(sessionId)
          })
          return Promise.resolve()
        }
        this.scheduled.delete(sessionId)
        return this.step(sessionId).finally(leave ?? undefined)
      })
      .then(() => deferred)
      .catch((error: unknown) => {
        if (this.scheduled.get(sessionId) === completion) {
          this.scheduled.delete(sessionId)
        }
        this.deps.logger.warn('draining queued messages failed', {
          scope: 'queued-drain',
          sessionId,
          error
        })
      })
      .finally(resolve)
  }

  private admitted(
    sessionId: string,
    claimed: { clientMessageId: string; body: AgentJournalMessageItem; steer: boolean }
  ): void {
    const record = this.deps.getRecord(sessionId)
    if (record) {
      this.deps.onMessageAdmitted?.({
        sessionId,
        workspaceId: record.location.workspaceId,
        clientMessageId: claimed.clientMessageId,
        body: claimed.body,
        joinsRunningTurn: claimed.steer
      })
    }
  }

  private async step(sessionId: string): Promise<void> {
    const session = this.deps.sessions.get(sessionId)
    if (this.disposed || !session) {
      return
    }
    // Without its kept agent the chat looks idle, and a card claimed now would start a second turn.
    if (!session.child && (await this.deps.keptAgentPending?.(sessionId))) {
      return
    }
    const journal = session.journal
    if (journal.queuedMessages.waitingCount() === 0 && journal.reopenFloor() === null) {
      return
    }
    const fence = this.deps.conversationFence(sessionId)
    // A guarded host claims only the card its guard passed, asked within the claim's lane.
    let refused: { error: unknown } | undefined
    const admit: JournalAutomaticAdmit | undefined = this.deps.assertQueuedMessageAllowed
      ? (card) => {
          try {
            admitQueuedMessage(this.deps, sessionId, card.messageId, card.body)
            return true
          } catch (error) {
            refused = { error }
            return false
          }
        }
      : undefined
    const result = await journal.claimAutomaticSubmission(
      { clientMessageId: createStructuredAgentSessionOperationId(randomUUID), fence },
      async () => {
        const selection = await this.deps.captureSelection(sessionId, journal)
        if (this.disposed || this.deps.sessions.get(sessionId) !== session) {
          throw new AgentSessionJournalError('journal_closed', 'queued delivery was cancelled')
        }
        return selection
      },
      (source) => this.deps.queuedAgentMessageOwed?.(sessionId, source) ?? 'owed',
      this.deps.submissionReceipt?.(sessionId),
      admit,
      async () => {
        const owes = (await this.deps.owedWork?.(sessionId)) ?? false
        // Asked mid-claim: a quit or close meanwhile cancels the claim, as after the capture.
        if (this.disposed || this.deps.sessions.get(sessionId) !== session) {
          throw new AgentSessionJournalError('journal_closed', 'queued delivery was cancelled')
        }
        return owes
      }
    )
    const retry = this.retries.get(session)
    if (retry) {
      clearTimeout(retry.timer)
      this.retries.delete(session)
    }
    if (result.kind === 'needs-admission') {
      if (refused?.error instanceof QueuedMessageAdmissionUnavailableError) {
        const delay = Math.min((retry?.delay ?? 25) * 2, 30_000)
        const timer = setTimeout(() => {
          if (this.deps.sessions.get(sessionId) === session) {
            this.schedule(sessionId)
          }
        }, delay).unref()
        this.retries.set(session, { delay, timer })
        return
      }
      // A card whose turn ended for good returns as stopped; any other refusal is held as a failed send.
      const turnEnded =
        refused?.error instanceof BotFailureError &&
        refused.error.data.botFailure.code === 'groupTurnInactive'
      await (turnEnded
        ? journal.queuedMessages.returnStopped([result.messageId])
        : journal.queuedMessages.hold({
            messageIds: [result.messageId],
            reason: QUEUED_MESSAGE_PAUSED_SEND_FAILED
          }))
      throw refused?.error ?? new Error('queued message was not admitted')
    }
    if (result.kind === 'claimed') {
      // A picked card is told at its handover, whatever agent the chat is on by then.
      if (!(this.deps.isProviderSwitchReleased?.() && result.targetSelection)) {
        this.admitted(sessionId, result)
      }
      this.deps.wakeDelivery(sessionId)
    } else if (result.kind === 'failed') {
      throw restoreJournalSqlFailure(result.failure)
    }
  }
}
