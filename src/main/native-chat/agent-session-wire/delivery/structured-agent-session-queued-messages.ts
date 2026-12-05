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
import { pickedSendTakenBack, pickStillResolving } from './structured-agent-session-queued-pause'
import type { JournalWriterSettled } from '../../agent-session-journal/journal-sql-failure'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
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
  wakeDelivery: (sessionId: string) => void
  /** The daemon still holds this chat's agent from the last run; its attach writes and wakes the drain. */
  keptAgentPending?: (sessionId: string) => Promise<boolean>
  submissionReceipt?: (sessionId: string) => JournalOperationReceipt
  queuedAgentMessageOwed?: StructuredAgentSessionHostDeps['queuedAgentMessageOwed']
  onMessageAdmitted?: StructuredAgentSessionHostDeps['onMessageAdmitted']
  /** Commits a staged harness switch before claiming queued messages so the divider precedes them. */
  commitPendingProviderSwitch?: (sessionId: string) => Promise<boolean>
  /** Reads the account a claimed card's pick launches under; runs outside the chat's lane. */
  resolveTargetSelection?: (
    sessionId: string,
    target: StructuredAgentSessionTargetSelection
  ) => Promise<AgentSessionAccountHome | null>
  /** Stages that pick inside the lane; the delivery loop commits it before handover. */
  stageTargetSelection?: (
    sessionId: string,
    target: StructuredAgentSessionTargetSelection,
    clientMessageId: string,
    accountHome: AgentSessionAccountHome | null
  ) => Promise<boolean>
  /** Unreleased, claimed picks are ignored, so gate-off dispatch stays exactly as before. */
  isProviderSwitchReleased?: () => boolean
  logger: StructuredAgentSessionLogger
}

/** Re-derive gates per serialized step; consume at most one draft, whose submission gates the next. */
const PICK_SETTLE_ATTEMPTS = 4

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

  /** A claimed pick resolves its account outside the chat's lane, so Stop, close and later sends
   *  never wait on it; delivery parks on `pickResolving` until it lands. Back in the lane it stages
   *  only if the claim still stands. A pick that cannot resolve takes its send back as a held card,
   *  so it never runs elsewhere. */
  private async resolvePick(
    sessionId: string,
    session: StructuredAgentSessionHostSession,
    fence: number,
    claimed: {
      messageId: string
      clientMessageId: string
      body: AgentJournalMessageItem
      steer: boolean
    },
    target: StructuredAgentSessionTargetSelection
  ): Promise<void> {
    let resolved: { home: AgentSessionAccountHome | null } | { error: unknown }
    try {
      resolved = { home: (await this.deps.resolveTargetSelection?.(sessionId, target)) ?? null }
    } catch (error) {
      resolved = { error }
    }
    const mine = () => session.pickResolving === claimed.clientMessageId
    // Fails closed: unless this lands, the marker stays and delivery never hands the send to the
    // old agent; a Stop that takes the send back clears it (pickStillResolving).
    let landed = false
    const settle = () =>
      this.deps.serialize(sessionId, async () => {
        const { journal } = session
        const gone = () => this.disposed || this.deps.sessions.get(sessionId) !== session
        // Quit, close or a Stop took the send back meanwhile: their own recovery owns the card.
        if (
          !mine() ||
          gone() ||
          (await pickedSendTakenBack(journal, { forSubmission: claimed.clientMessageId })) ||
          gone()
        ) {
          landed = true
          return
        }
        if ('home' in resolved) {
          try {
            const staged = await this.deps.stageTargetSelection?.(
              sessionId,
              target,
              claimed.clientMessageId,
              resolved.home
            )
            // Commit here when nothing is owed, as a step would, so delivery hands the send over.
            if (staged) {
              await this.deps.commitPendingProviderSwitch?.(sessionId).catch((error: unknown) =>
                this.deps.logger.warn('committing a queued target failed', {
                  scope: 'queued-target-selection',
                  sessionId,
                  error
                })
              )
            }
            this.admitted(sessionId, claimed)
            landed = true
            return
          } catch (error) {
            resolved = { error }
          }
        }
        await this.holdFailedPick(journal, fence, claimed)
        landed = true
        this.deps.logger.warn(`resolving queued target ${target.agent} failed`, {
          scope: 'queued-target-selection',
          sessionId,
          error: resolved.error
        })
      })
    try {
      // A transient journal failure retries, so the parked send never waits on a Stop or reopen.
      for (let attempt = 1; !this.disposed && mine(); attempt++) {
        try {
          await settle()
          break
        } catch (error) {
          if (attempt >= PICK_SETTLE_ATTEMPTS || this.disposed || !mine()) {
            this.deps.logger.warn('settling a queued target failed; its send stays parked', {
              scope: 'queued-target-selection',
              sessionId,
              error
            })
            break
          }
          // Unref'd, and the loop rechecks disposal, so a quit never waits on or runs after it.
          await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt).unref())
        }
      }
    } finally {
      if (landed && mine()) {
        session.pickResolving = undefined
      }
      this.deps.wakeDelivery(sessionId)
      this.schedule(sessionId)
    }
  }

  /** Takes the claimed send back and holds its card; a failed take-back throws, never runs on. */
  private async holdFailedPick(
    journal: StructuredAgentSessionHostSession['journal'],
    fence: number,
    claimed: { messageId: string; clientMessageId: string }
  ): Promise<void> {
    const commit = await journal.write({
      kind: 'hold-unsent',
      fence,
      hold: {
        cause: 'chatClosed',
        select: { only: { clientMessageId: claimed.clientMessageId, fence } }
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hold-unsent returns the settled newest sequence or writer failure.
    const result = commit.value as JournalWriterSettled<number | null>
    if ('failure' in result) {
      throw restoreJournalSqlFailure(result.failure)
    }
    await journal.queuedMessages.hold({
      messageIds: [claimed.messageId],
      reason: QUEUED_MESSAGE_PAUSED_SEND_FAILED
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
    // One pick resolves at a time; its landing schedules the next step.
    if (await pickStillResolving(session, () => this.schedule(sessionId))) {
      return
    }
    if (this.deps.getRecord(sessionId)?.pendingProviderSwitch) {
      const switched = await this.deps.commitPendingProviderSwitch?.(sessionId)
      if (switched || this.deps.getRecord(sessionId)?.pendingProviderSwitch) {
        return
      }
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
    if (result.kind === 'needs-admission') {
      // A card the guard refuses is held as a failed send.
      await journal.queuedMessages.hold({
        messageIds: [result.messageId],
        reason: QUEUED_MESSAGE_PAUSED_SEND_FAILED
      })
      throw refused?.error ?? new Error('queued message was not admitted')
    }
    if (result.kind === 'claimed') {
      const target = this.deps.isProviderSwitchReleased?.() ? result.targetSelection : undefined
      if (target) {
        // Delivery waits on this until the pick is staged, or its send is taken back.
        session.pickResolving = result.clientMessageId
        void this.resolvePick(sessionId, session, fence, result, target)
        return
      }
      this.admitted(sessionId, result)
      this.deps.wakeDelivery(sessionId)
    } else if (result.kind === 'failed') {
      throw restoreJournalSqlFailure(result.failure)
    }
  }
}
