import { randomUUID } from 'node:crypto'
import { trackCodexTierChange } from './structured-agent-session-tier-rollback'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import { structuredAgentSessionSendSwitchesAgent } from '../../../../shared/agent-session/requests/structured-agent-session-send-delivery'
import { updateAllowsSend } from '../termination/structured-agent-session-update-admission'
import { TerminalUpdateAdmissionClosedError } from '../../../runtime/terminal/stop/terminal-update-admission'
import { QueuedMessageAdmissionUnavailableError } from '../../agent-session-journal/queued-messages/queued-message-consume-error'
import { createStructuredAgentSessionOperationId } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import {
  onJournalReceiptCommitted,
  type JournalOperationReceipt
} from '../../agent-session-journal/writing/journal-row-writer'
import type {
  JournalAutomaticAdmit,
  JournalAutomaticSelection,
  JournalAutomaticSubmissionResult
} from '../../agent-session-journal/journal-automatic-submission'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/store/journal-sql-store'
import { restoreJournalSqlFailure } from '../../agent-session-journal/journal-sql-failure'
import { AgentSessionJournalError } from '../../agent-session-journal/writing/journal-write-guards'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { QUEUED_MESSAGE_PAUSED_SEND_FAILED } from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import { isBotGroupMemberSession } from '../../../../shared/bots/bot-group'
import { liftStructuredQueueRestartHold } from './structured-agent-session-queued-pause'
import { BotFailureError } from '../../../../shared/bots/bot-failure-copy'
import { admitQueuedMessage } from './structured-agent-session-queued-mail'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
export { maybeQueueStructuredAgentSessionSend } from './structured-agent-session-send-admission'

export type QueuedMessageDrainDeps = {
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
  prepareTier?: (
    sessionId: string,
    card: Extract<JournalAutomaticSubmissionResult, { kind: 'needs-codex-tier' }>
  ) => Promise<{ needsNewTurn: boolean; rollback?: () => Promise<void> }>
  wakeDelivery: (sessionId: string) => void
  /** The daemon still holds this chat's agent from the last run; its attach writes and wakes the drain. */
  keptAgentPending?: (sessionId: string) => Promise<boolean>
  submissionReceipt?: (sessionId: string) => JournalOperationReceipt
  queuedAgentMessageOwed?: StructuredAgentSessionHostDeps['queuedAgentMessageOwed']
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
    this.scheduled.add(sessionId)
    void this.deps
      .serialize(sessionId, () => {
        this.scheduled.delete(sessionId)
        return this.step(sessionId)
      })
      .catch((error: unknown) => {
        this.scheduled.delete(sessionId)
        this.deps.logger.warn('draining queued messages failed', {
          scope: 'queued-drain',
          sessionId,
          error
        })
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
    if (isBotGroupMemberSession(sessionId) && this.deps.restartContinued?.()) {
      await liftStructuredQueueRestartHold(journal, fence)
    }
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
            if (!updateAllowsSend(this.deps, sessionId, switchesAgent)) {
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
    const clientMessageId = createStructuredAgentSessionOperationId(randomUUID)
    const claim = (
      receipt?: JournalOperationReceipt,
      tierAttempt?: JournalAutomaticSelection['tierAttempt']
    ) =>
      journal.claimAutomaticSubmission(
        { clientMessageId, fence },
        async () => {
          const selection = await this.deps.captureSelection(sessionId, journal)
          if (this.disposed || this.deps.sessions.get(sessionId) !== session) {
            throw new AgentSessionJournalError('journal_closed', 'queued delivery was cancelled')
          }
          return tierAttempt ? { ...selection, tierAttempt } : selection
        },
        (source) => this.deps.queuedAgentMessageOwed?.(sessionId, source) ?? 'owed',
        receipt,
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
    let result = await claim(this.deps.submissionReceipt?.(sessionId))
    if (result.kind === 'needs-codex-tier') {
      const { messageId, fingerprint } = result
      const receipt = this.deps.submissionReceipt?.(sessionId)
      const change = await this.deps.prepareTier?.(sessionId, result)
      const rollback = trackCodexTierChange(journal, clientMessageId, change?.rollback)
      let consumed = false
      try {
        const tracked =
          receipt &&
          onJournalReceiptCommitted(receipt, () => {
            consumed = true
          })
        result = await claim(tracked, {
          messageId,
          fingerprint,
          refused: change?.needsNewTurn ?? true
        })
        consumed = result.kind === 'claimed'
      } finally {
        if (!consumed) {
          await rollback?.()
        }
      }
    }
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
      // A command has no words to keep, and a card left behind would hold off idle compaction.
      const turnEnded =
        refused?.error instanceof BotFailureError &&
        refused.error.data.botFailure.code === 'groupTurnInactive'
      await (refused?.command
        ? journal.queuedMessages.withdraw([result.messageId])
        : turnEnded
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
