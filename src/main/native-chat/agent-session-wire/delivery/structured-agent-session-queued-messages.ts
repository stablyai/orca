import { moving } from '../host/structured-agent-session-account-move-transition'
import { randomUUID } from 'node:crypto'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import { structuredAgentSessionSendSwitchesAgent } from '../../../../shared/agent-session/requests/structured-agent-session-send-delivery'
import { updateAllowsSend } from '../termination/structured-agent-session-update-admission'
import { TerminalUpdateAdmissionClosedError } from '../../../runtime/terminal/stop/terminal-update-admission'
import {
  QueuedMessageAdmissionUnavailableError,
  QueuedMessageNotOwedError
} from '../../agent-session-journal/queued-messages/queued-message-consume-error'
import { createStructuredAgentSessionOperationId } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import type { JournalOperationReceipt } from '../../agent-session-journal/writing/journal-row-writer'
import type {
  AcpCancelSteer,
  JournalAutomaticAdmit,
  JournalAutomaticSelection
} from '../../agent-session-journal/journal-automatic-submission'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/store/journal-sql-store'
import { restoreJournalSqlFailure } from '../../agent-session-journal/journal-sql-failure'
import { AgentSessionJournalError } from '../../agent-session-journal/writing/journal-write-guards'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { isBotGroupMemberSession } from '../../../../shared/bots/groups/bot-group'
import { liftStructuredQueueRestartHold } from './structured-agent-session-queued-pause'
import { markAutomaticRelease } from '../providers/structured-agent-session-dispatch-input'
import { isOrchestrationMessage } from '#shared/agent-session/journal/agent-session-message-source'
import {
  admitQueuedMessage,
  hasQueuedAgentMail,
  settleRefusedQueuedCard
} from './structured-agent-session-queued-mail'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
export { maybeQueueStructuredAgentSessionSend } from './structured-agent-session-send-admission'

type QueuedMessageDrainDeps = {
  assertQueuedMessageAllowed?: StructuredAgentSessionHostDeps['assertQueuedMessageAllowed']
  chatPaused?: (sessionId: string) => boolean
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
  cancelTurnForSteer?: (sessionId: string, options?: AcpCancelSteer) => void
  /** A check ended: mail left out of the published queue while it ran is due. */
  publishLeftOut?: (sessionId: string) => void
  /** The daemon still holds this chat's agent from the last run; its attach writes and wakes the drain. */
  keptAgentPending?: (sessionId: string) => Promise<boolean>
  submissionReceipt?: (sessionId: string) => JournalOperationReceipt
  queuedAgentMessageOwed?: StructuredAgentSessionHostDeps['queuedAgentMessageOwed']
  /** Agent mail in this chat waits for its stopped distro; `run` is called once it may go. */
  agentMailWaits?: (sessionId: string, run: () => void) => Promise<boolean>
  onMessageAdmitted?: StructuredAgentSessionHostDeps['onMessageAdmitted']
  /** Whether this start has carried on what a restart cut, so a group's waiting posts may go on. */
  restartContinued?: () => boolean
  /** Unreleased, claimed picks are ignored, so gate-off dispatch stays exactly as before. */
  isProviderSwitchReleased?: () => boolean
  logger: StructuredAgentSessionLogger
}

/** Re-derive gates per serialized step; consume at most one draft, whose submission gates the next. */
export class StructuredAgentSessionQueuedMessageDrain {
  private readonly scheduled = new Set<string>()
  /** Chats whose queue is being checked now. Every check's end clears its chat, failed ones too. */
  readonly checking = new Set<string>()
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
    this.checking.add(sessionId)
    if (this.scheduled.has(sessionId)) {
      return
    }
    this.scheduled.add(sessionId)
    void this.deps
      .serialize(sessionId, () => {
        this.scheduled.delete(sessionId)
        return this.step(sessionId)
      })
      // After a claim the check already scheduled goes on to the next card.
      .then((claimed) => claimed && this.scheduled.has(sessionId))
      .catch((error: unknown) => {
        this.scheduled.delete(sessionId)
        this.deps.logger.warn('draining queued messages failed', {
          scope: 'queued-drain',
          sessionId,
          error
        })
      })
      .then((checksNext) => {
        if (!checksNext) {
          this.checking.delete(sessionId)
          this.deps.publishLeftOut?.(sessionId)
        }
      })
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

  /** One that can't be read now goes on to the claim, which asks again and retries. */
  private knownPaused(sessionId: string): boolean {
    try {
      return this.deps.chatPaused?.(sessionId) === true
    } catch {
      return false
    }
  }

  /** True when it claimed a card. */
  private async step(sessionId: string): Promise<boolean | undefined> {
    const session = this.deps.sessions.get(sessionId)
    if (this.disposed || !session || moving.has(session.journal) || this.knownPaused(sessionId)) {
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
    if (isBotGroupMemberSession(sessionId) && this.deps.restartContinued?.()) {
      await liftStructuredQueueRestartHold(journal, fence)
    }
    const mailWaits =
      (await hasQueuedAgentMail(journal.queuedMessages)) &&
      (await this.deps.agentMailWaits?.(sessionId, () => this.schedule(sessionId)))
    // A guarded host claims only the card its guard passed, asked within the claim's lane.
    let refused: { error: unknown; command: boolean } | undefined
    const admit: JournalAutomaticAdmit | undefined = this.deps.assertQueuedMessageAllowed
      ? (card) => {
          try {
            const switchesAgent =
              !!card.targetSelection &&
              (this.deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased()) &&
              structuredAgentSessionSendSwitchesAgent(
                card.targetSelection.agent,
                this.deps.getRecord(sessionId)?.provider
              )
            // A pause or an update can land while the claim waits.
            if (
              this.deps.chatPaused?.(sessionId) ||
              !updateAllowsSend(this.deps, sessionId, switchesAgent)
            ) {
              throw new QueuedMessageAdmissionUnavailableError(
                new TerminalUpdateAdmissionClosedError()
              )
            }
            admitQueuedMessage(this.deps, sessionId, card.messageId, card.body)
            return true
          } catch (error) {
            refused = { error, command: card.body.command !== undefined }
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
      (source) => {
        const owed = this.deps.queuedAgentMessageOwed?.(sessionId, source) ?? 'owed'
        return owed === 'owed' && mailWaits && isOrchestrationMessage(source) ? 'unavailable' : owed
      },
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
      // A command has no words to keep, and a card left behind would hold off idle compaction.
      await (refused?.command
        ? journal.queuedMessages.withdraw([result.messageId])
        : settleRefusedQueuedCard(journal.queuedMessages, result.messageId, refused?.error))
      if (refused?.error instanceof QueuedMessageNotOwedError) {
        this.schedule(sessionId)
        return
      }
      throw refused?.error ?? new Error('queued message was not admitted')
    }
    if (result.kind === 'cancel-steer') {
      this.deps.cancelTurnForSteer?.(sessionId, result)
      return false
    }
    if (result.kind === 'claimed') {
      markAutomaticRelease(journal, result.clientMessageId)
      // A picked card is told at its handover, whatever agent the chat is on by then.
      if (!(this.deps.isProviderSwitchReleased?.() && result.targetSelection)) {
        this.admitted(sessionId, result)
      }
      this.deps.wakeDelivery(sessionId)
    } else if (result.kind === 'failed') {
      throw restoreJournalSqlFailure(result.failure)
    }
    return result.kind === 'claimed'
  }
}
