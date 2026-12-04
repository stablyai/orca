import { randomUUID } from 'node:crypto'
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
import { admitQueuedMessage } from './structured-agent-session-queued-mail'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
export { maybeQueueStructuredAgentSessionSend } from './structured-agent-session-send-admission'

export type QueuedMessageDrainDeps = {
  assertQueuedMessageAllowed?: (sessionId: string, messageId: string) => void
  getRecord: (sessionId: string) => AgentSessionRecord | null
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  conversationFence: (sessionId: string) => number
  captureSelection: (
    sessionId: string,
    journal: SqlAgentSessionJournal
  ) => Promise<JournalAutomaticSelection>
  wakeDelivery: (sessionId: string) => void
  /** The daemon still holds this chat's agent from the last run; its attach writes and wakes the drain. */
  keptAgentPending?: (sessionId: string) => Promise<boolean>
  /** Nothing the next selection could take; skips the claim. */
  idle?: (sessionId: string, journal: SqlAgentSessionJournal) => Promise<boolean>
  submissionReceipt?: (sessionId: string) => JournalOperationReceipt
  queuedAgentMessageOwed?: StructuredAgentSessionHostDeps['queuedAgentMessageOwed']
  onMessageAdmitted?: StructuredAgentSessionHostDeps['onMessageAdmitted']
  /** Commits a staged harness switch before claiming queued messages so the divider precedes them. */
  commitPendingProviderSwitch?: (sessionId: string) => Promise<boolean>
  /** Stages the pick of the card just claimed; the delivery loop commits it before handover. */
  stageTargetSelection?: (
    sessionId: string,
    target: StructuredAgentSessionTargetSelection,
    clientMessageId: string,
    closed: () => boolean
  ) => Promise<boolean>
  /** Unreleased, claimed picks are ignored, so gate-off dispatch stays exactly as before. */
  isProviderSwitchReleased?: () => boolean
  logger: StructuredAgentSessionLogger
}

/** The send a claimed card's message was admitted as before: the send the card was kept from, or
 *  the card's first attempt. */
export async function firstQueuedMessageAdmission(
  journal: SqlAgentSessionJournal,
  claimed: { messageId: string; clientMessageId: string }
): Promise<string | undefined> {
  if (await journal.reads.submission(claimed.messageId)) {
    return claimed.messageId
  }
  const attempts = await journal.reads.input({ kind: 'linked-to', messageId: claimed.messageId })
  return attempts.submissions.find((entry) => entry.clientMessageId !== claimed.clientMessageId)
    ?.clientMessageId
}

/** Re-derive gates per serialized step; consume at most one draft, whose submission gates the next. */
export class StructuredAgentSessionQueuedMessageDrain {
  private readonly scheduled = new Set<string>()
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

  /** A pick that cannot resolve takes its send back as a held card, so it never runs elsewhere. */
  private async stageTargetSelection(
    sessionId: string,
    journal: StructuredAgentSessionHostSession['journal'],
    fence: number,
    claimed: {
      messageId: string
      clientMessageId: string
      targetSelection?: StructuredAgentSessionTargetSelection
    }
  ): Promise<void> {
    if (!claimed.targetSelection) {
      return
    }
    try {
      await this.deps.stageTargetSelection?.(
        sessionId,
        claimed.targetSelection,
        claimed.clientMessageId,
        () => this.disposed
      )
    } catch (error) {
      await journal.write({
        kind: 'hold-unsent',
        fence,
        hold: {
          cause: 'chatClosed',
          select: { only: { clientMessageId: claimed.clientMessageId, fence } }
        }
      })
      await journal.queuedMessages.hold({
        messageIds: [claimed.messageId],
        reason: QUEUED_MESSAGE_PAUSED_SEND_FAILED
      })
      this.deps.logger.warn(`resolving queued target ${claimed.targetSelection.agent} failed`, {
        scope: 'queued-target-selection',
        sessionId,
        error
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
    if (this.deps.getRecord(sessionId)?.pendingProviderSwitch) {
      const switched = await this.deps.commitPendingProviderSwitch?.(sessionId)
      if (switched || this.deps.getRecord(sessionId)?.pendingProviderSwitch) {
        return
      }
    }
    if (await this.deps.idle?.(sessionId, journal)) {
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
      admit
    )
    if (result.kind === 'needs-admission') {
      // A card the guard refuses is held as a failed send.
      await journal.queuedMessages.hold({
        messageIds: [result.messageId],
        reason: QUEUED_MESSAGE_PAUSED_SEND_FAILED
      })
      throw refused?.error ?? new Error('queued message was not admitted')
    }
    if (result.kind === 'claimed') {
      if (result.targetSelection && this.deps.isProviderSwitchReleased?.()) {
        await this.stageTargetSelection(sessionId, journal, fence, result)
      }
      const record = this.deps.getRecord(sessionId)
      const record = this.deps.onMessageAdmitted ? this.deps.getRecord(sessionId) : null
      if (record) {
        const first = result.body.from
          ? undefined
          : await firstQueuedMessageAdmission(journal, result)
        this.deps.onMessageAdmitted?.({
          sessionId,
          workspaceId: record.location.workspaceId,
          clientMessageId: result.clientMessageId,
          body: result.body,
          joinsRunningTurn: result.steer,
          ...(first ? { firstAdmittedAs: first } : {})
        })
      }
      this.deps.wakeDelivery(sessionId)
    } else if (result.kind === 'failed') {
      throw restoreJournalSqlFailure(result.failure)
    }
  }
}
