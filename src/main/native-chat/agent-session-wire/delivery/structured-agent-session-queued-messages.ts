import { moving } from '../host/structured-agent-session-account-move-transition'
import { randomUUID } from 'node:crypto'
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
import type { JournalOperationReceipt } from '../../agent-session-journal/writing/journal-row-writer'
import type {
  JournalAutomaticAdmit,
  JournalAutomaticSelection,
  JournalAutomaticSubmissionResult
} from '../../agent-session-journal/journal-automatic-submission'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/store/journal-sql-store'
import { restoreJournalSqlFailure } from '../../agent-session-journal/journal-sql-failure'
import { AgentSessionJournalError } from '../../agent-session-journal/writing/journal-write-guards'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { isBotGroupMemberSession } from '../../../../shared/bots/groups/bot-group'
import { liftStructuredQueueRestartHold } from './structured-agent-session-queued-pause'
import { isOrchestrationMessage } from '#shared/agent-session/journal/agent-session-message-source'
import {
  admitQueuedMessage,
  hasQueuedAgentMail,
  settleRefusedQueuedCard
} from './structured-agent-session-queued-mail'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
export { maybeQueueStructuredAgentSessionSend } from './structured-agent-session-send-admission'

type AutomaticNeedsAdmissionCard = Extract<
  JournalAutomaticSubmissionResult,
  { kind: 'needs-admission' }
>

const MAX_PREPARE_ATTEMPTS = 4

function preparedCardKey(
  card: Pick<AutomaticNeedsAdmissionCard, 'messageId' | 'fingerprint' | 'targetSelection'>,
  chatPermissionMode: string | undefined
): string {
  return JSON.stringify([
    card.messageId,
    card.fingerprint,
    card.targetSelection ?? null,
    chatPermissionMode ?? null
  ])
}

/** Runs two-phase automatic claim so `prepareQueuedMessage` always targets the exact eligible card
 *  (skipping held cards) and re-prepares if card identity, fingerprint, target selection, or chat
 *  permission mode changes before the atomic SQLite claim commits. */
export async function claimPreparedQueuedMessage(input: {
  claim: (admit?: JournalAutomaticAdmit) => Promise<JournalAutomaticSubmissionResult>
  baseAdmit?: JournalAutomaticAdmit
  /** Synchronous live policy check run inside `admit`: true forces re-preparation before commit. */
  needsPrepare?: (card: AutomaticNeedsAdmissionCard) => boolean
  prepareQueuedMessage?: (card: AutomaticNeedsAdmissionCard) => Promise<void>
  settleRefused: (messageId: string, error: unknown) => Promise<unknown>
  getChatPermissionMode?: () => string | undefined
  isActive: () => boolean
}): Promise<JournalAutomaticSubmissionResult | { kind: 'cancelled' }> {
  if (!input.baseAdmit && !input.prepareQueuedMessage) {
    return input.claim(undefined)
  }
  let preparedKey: string | null = null
  let attempts = 0
  for (;;) {
    let pendingPrepare: AutomaticNeedsAdmissionCard | undefined
    const admit: JournalAutomaticAdmit = (card) => {
      if (input.baseAdmit && !input.baseAdmit(card)) {
        return false
      }
      if (input.prepareQueuedMessage) {
        const key = preparedCardKey(card, input.getChatPermissionMode?.())
        if (preparedKey !== key || input.needsPrepare?.(card) === true) {
          pendingPrepare = card
          return false
        }
      }
      return true
    }
    const result = await input.claim(admit)
    if (result.kind === 'needs-admission' && pendingPrepare) {
      if (!input.isActive()) {
        return { kind: 'cancelled' }
      }
      if (attempts >= MAX_PREPARE_ATTEMPTS) {
        const error = new Error('Queued message changed while preparing permissions; try again.')
        await input.settleRefused(pendingPrepare.messageId, error)
        throw error
      }
      attempts += 1
      try {
        await input.prepareQueuedMessage!(pendingPrepare)
      } catch (error) {
        await input.settleRefused(pendingPrepare.messageId, error)
        throw error
      }
      preparedKey = preparedCardKey(pendingPrepare, input.getChatPermissionMode?.())
      continue
    }
    return result
  }
}

type QueuedMessageDrainDeps = {
  assertQueuedMessageAllowed?: (sessionId: string, messageId: string) => void
  /** Synchronous live check inside `admit`: true forces re-preparation (closes bot-downgrade TOCTOU). */
  needsQueuedMessagePrepare?: (
    sessionId: string,
    card: { messageId: string; body: AgentJournalMessageItem }
  ) => boolean
  /** Runs in-lock before claiming a waiting queued card; throws to refuse dispatch of that card. */
  prepareQueuedMessage?: (
    sessionId: string,
    card: { messageId: string; body: AgentJournalMessageItem }
  ) => Promise<void>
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
    const baseAdmit: JournalAutomaticAdmit | undefined = this.deps.assertQueuedMessageAllowed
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
    const result = await claimPreparedQueuedMessage({
      claim: (admit) =>
        journal.claimAutomaticSubmission(
          {
            clientMessageId: createStructuredAgentSessionOperationId(randomUUID),
            fence: this.deps.conversationFence(sessionId)
          },
          async () => {
            const selection = await this.deps.captureSelection(sessionId, journal)
            if (this.disposed || this.deps.sessions.get(sessionId) !== session) {
              throw new AgentSessionJournalError('journal_closed', 'queued delivery was cancelled')
            }
            return selection
          },
          (source) => {
            const owed = this.deps.queuedAgentMessageOwed?.(sessionId, source) ?? 'owed'
            return owed === 'owed' && mailWaits && isOrchestrationMessage(source)
              ? 'unavailable'
              : owed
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
        ),
      baseAdmit,
      needsPrepare: this.deps.needsQueuedMessagePrepare
        ? (card) => this.deps.needsQueuedMessagePrepare!(sessionId, card)
        : undefined,
      prepareQueuedMessage: this.deps.prepareQueuedMessage
        ? (card) => this.deps.prepareQueuedMessage!(sessionId, card)
        : undefined,
      settleRefused: (messageId, error) =>
        settleRefusedQueuedCard(journal.queuedMessages, messageId, error),
      getChatPermissionMode: () => this.deps.getRecord(sessionId)?.permissionMode,
      isActive: () => !this.disposed && this.deps.sessions.get(sessionId) === session
    })
    if (result.kind === 'cancelled') {
      return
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
      // A command has no words to keep, and a card left behind would hold off idle compaction.
      await (refused?.command
        ? journal.queuedMessages.withdraw([result.messageId])
        : settleRefusedQueuedCard(journal.queuedMessages, result.messageId, refused?.error))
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
    return result.kind === 'claimed'
  }
}
