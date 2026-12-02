import { OrcaRuntimeWithBindPtyIncarnationHandle } from '../identity/terminal-handle-bindings'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import {
  buildPtyTerminalWaitBlockedResult,
  buildPtyTerminalWaitExitError,
  buildPtyTerminalWaitResult
} from './terminal-wait-results'
import type { AgentStatus } from '../../../../shared/agent-status/title/agent-title-core'
import { detectExplicitIdleStatusFromTitle } from './terminal-wait-detection'
import { readTerminalWaitText } from './terminal-wait-tail-state'
import { evaluateTuiIdle } from './tui-idle-evidence'
import {
  hasQuietAntigravityComposer,
  isStatuslessPty,
  prepareUnverifiedAntigravityMail
} from './antigravity-mail-readiness'
import { settlesForMidTurnInput, terminalDeliveryRefusal } from './terminal-delivery-refusal'
import { ptyTuiIdleEvidence } from './tui-idle-evidence-source'
import { TUI_IDLE_QUIESCENCE_MS } from './terminal-idle-policy'
import { USER_INPUT_HOLD_CAP_MS } from './claude-open-dialog-hold'
import {
  readTerminalComposerTypedText,
  type TerminalCursorContext
} from '../../../../shared/terminal/input/terminal-composer-draft'
import { openCodeComposerHoldsDraft } from '../../../../shared/terminal/input/opencode-composer'
import { piComposerHoldsDraft } from '../../../../shared/terminal/input/pi-composer'
import { antigravityComposerHoldsDraft } from '../../../../shared/terminal/input/antigravity-composer'
import { isMailboxTerminalTakingInput } from '../../orchestration/mailbox/routing/mailbox-owner'
import type { MailboxDeliveryHold } from '../../orchestration/mailbox/delivery-hold/mailbox-delivery-hold'
import { tuiAgentDisplayName } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { receiptMailboxOwnershipHold } from '../../orchestration/mailbox/delivery-hold/receipt-mailbox-ownership'

const DIALOG_HOLD_RECHECK_MS = 2000
// Hold briefly after a live keystroke so notices never flush mid-word before the echo renders.
const ACTIVE_TYPING_HOLD_MS = 1500
const CORROBORATED_HOLDS: ReadonlySet<MailboxDeliveryHold['kind']> = new Set([
  'prompt',
  'draft',
  'blocked',
  'overlay'
])

export abstract class OrcaRuntimeWithResolveExitWaiters extends OrcaRuntimeWithBindPtyIncarnationHandle {
  protected resolvePtyExitWaiters(pty: RuntimePtyWorktreeRecord, ptyId: string): void {
    for (const waiter of this.terminalWaiters.forPty(ptyId)) {
      if (waiter.condition === 'exit') {
        this.terminalWaiters.resolve(waiter, buildPtyTerminalWaitResult(waiter.handle, 'exit', pty))
      } else {
        // Why: after exit, conditions like tui-idle can never be satisfied — reject now instead of spinning the poll until timeout on a dead process.
        this.terminalWaiters.remove(waiter)
        waiter.reject(buildPtyTerminalWaitExitError(pty))
      }
    }
  }

  protected resolvePtyTuiIdleWaiters(pty: RuntimePtyWorktreeRecord, ptyId: string): void {
    const waiters = this.terminalWaiters
      .forPty(ptyId)
      .filter((waiter) => waiter.condition === 'tui-idle')
    if (waiters.length === 0) {
      return
    }
    // Re-rank titles: weak readiness cannot see tail-truncated dialogs and must wait for a rendered-screen poll.
    const evidence = ptyTuiIdleEvidence(this.tuiIdleEvidenceSource, pty, () =>
      readTerminalWaitText(pty)
    )
    let standardVerdict: ReturnType<typeof evaluateTuiIdle> | undefined
    let launchVerdict: ReturnType<typeof evaluateTuiIdle> | undefined
    for (const waiter of waiters) {
      const verdict = waiter.launchReadiness
        ? (launchVerdict ??= evaluateTuiIdle({ ...evidence, launchReadiness: true }))
        : (standardVerdict ??= evaluateTuiIdle(evidence))
      if (verdict.kind === 'blocked') {
        this.terminalWaiters.resolve(
          waiter,
          buildPtyTerminalWaitBlockedResult(waiter.handle, 'tui-idle', pty, verdict.reason)
        )
      } else if (
        verdict.kind === 'ready-strong' ||
        (waiter.acceptsMidTurnInput &&
          settlesForMidTurnInput(verdict, ptyId, this.tuiIdleEvidenceSource))
      ) {
        this.terminalWaiters.resolve(
          waiter,
          buildPtyTerminalWaitResult(waiter.handle, 'tui-idle', pty)
        )
      }
    }
  }

  /** Point a terminal at its mail once it takes input and is settled; refusal re-arms the recheck. */
  override deliverPendingMessagesForHandle(
    handle: string,
    reservedTypes?: ReadonlySet<string>
  ): void {
    try {
      const terminal = this.orchestrationMailboxDeliveryTarget.resolveTerminal(handle)
      if (terminal) {
        this.prepareUnverifiedAntigravityMail(terminal.ptyId, () =>
          this.deliverPendingMessagesForHandle(handle, reservedTypes)
        )
      }
    } catch {
      // Delivery below retains its existing recovery for an unreadable target.
    }
    super.deliverPendingMessagesForHandle(handle, reservedTypes)
  }

  protected deliverPendingMessagesForPty(ptyId: string): void {
    this.prepareUnverifiedAntigravityMail(ptyId, () => this.deliverPendingMessagesForPty(ptyId))
    const terminal = this.getOrchestrationMailboxTerminal(ptyId)
    if (
      terminal &&
      isMailboxTerminalTakingInput(terminal) &&
      this.checkDeliverySettledAndArmRecheck(ptyId)
    ) {
      this.orchestrationMailboxNotifications.deliverForTerminal(terminal)
    }
  }

  private antigravityMailAdmissionDeps() {
    return {
      getPty: (ptyId: string) => this.ptysById.get(ptyId),
      getPaneTerminalAgent: (ptyId: string) => this.getPaneTerminalAgent(ptyId),
      readCaughtUpRuledScreen: (ptyId: string) => this.readCaughtUpRuledScreen(ptyId),
      tuiIdleEvidenceSource: this.tuiIdleEvidenceSource,
      hasDeliverableMail: (ptyId: string) => {
        const terminal = this.getOrchestrationMailboxTerminal(ptyId)
        return !!terminal && this.orchestrationMailboxNotifications.hasDeliverableMail(terminal)
      },
      refreshForegroundAgent: (ptyId: string) => this.ptyForegroundAgent.refresh(ptyId),
      isAgentSettledForDelivery: (ptyId: string) => this.isAgentSettledForDelivery(ptyId),
      markLiveIdleWithoutDelivering: (ptyId: string, title: string) =>
        void this.applyTrackedPtyTitle(ptyId, title, title, undefined, {
          statusOnly: true,
          status: 'idle',
          deliverPendingMail: false
        }),
      armDeliveryRecheck: (ptyId: string) => this.armDeliveryRecheck(ptyId)
    }
  }

  private prepareUnverifiedAntigravityMail(ptyId: string, onIdentified: () => void): void {
    prepareUnverifiedAntigravityMail(ptyId, this.antigravityMailAdmissionDeps(), onIdentified)
  }

  /** Edge-driven delivery needs a one-shot recheck when quiet evidence may later settle; otherwise hookless agents can strand queued mail without another title/graph/message edge. */
  protected checkDeliverySettledAndArmRecheck(ptyId: string): boolean {
    if (this.isAgentSettledForDelivery(ptyId)) {
      this.clearDeliveryRecheck(ptyId)
      return true
    }
    this.armDeliveryRecheck(ptyId)
    return false
  }

  protected clearDeliveryRecheck(ptyId: string): void {
    const timer = this.deliveryRecheckTimersByPtyId.get(ptyId)
    if (timer) {
      clearTimeout(timer)
      this.deliveryRecheckTimersByPtyId.delete(ptyId)
    }
  }

  private armDeliveryRecheck(ptyId: string): void {
    if (this.deliveryRecheckTimersByPtyId.has(ptyId)) {
      return
    }
    // Refusal can lift without another edge (hook deadlines, foreground recognition), but only waiting work needs the retry.
    const terminal = this.getOrchestrationMailboxTerminal(ptyId)
    if (!terminal || !this.orchestrationMailboxNotifications.hasDeliverableMail(terminal)) {
      return
    }
    // As a tui-idle wait does: a reattached idle agent prints nothing, so ask for the paint that settles it.
    this.requestReattachedRepaint(ptyId)
    // Schedule just beyond the quiet window and re-arm from fresher output if still streaming.
    const outputAt = this.readOutputClockAt(ptyId)
    const quietRemainingMs =
      outputAt === null ? 0 : TUI_IDLE_QUIESCENCE_MS - (Date.now() - outputAt)
    // A dialog or draft lifts only when the user acts, so poll it slowly rather than at 20 Hz.
    const delay =
      this.ptyDeliveryHold(ptyId) !== null || quietRemainingMs <= 0
        ? DIALOG_HOLD_RECHECK_MS
        : quietRemainingMs + 50
    const timer = setTimeout(() => {
      this.deliveryRecheckTimersByPtyId.delete(ptyId)
      // Delivery rechecks settlement first; the agent may have become busy again.
      this.deliverPendingMessagesForPty(ptyId)
    }, delay)
    timer.unref?.()
    this.deliveryRecheckTimersByPtyId.set(ptyId, timer)
  }

  /** Pointer plus Enter takes the waits' readiness ranking, plus a working verdict: agents queue or
   *  steer text sent mid-turn, so only dialogs, drafts and unsettled terminals hold mail. Callers
   *  separately require live status evidence. */
  protected isAgentSettledForDelivery(ptyId: string): boolean {
    return this.deliveryRefusal(ptyId) === null
  }

  /** Why delivery would not type a note for this mailbox now, for a send receipt: the gates' own reads,
   *  through the terminal delivery resolves (a Run's current coordinator, a Dispatch's assignee),
   *  once that terminal is shown to read the mailbox. */
  readTerminalMailHold(mailbox: string): MailboxDeliveryHold | null {
    const terminal = this.orchestrationMailboxDeliveryTarget.resolveTerminal(mailbox)
    if (!terminal) {
      return null
    }
    const db = this._orchestrationDb
    const notRead = db ? receiptMailboxOwnershipHold(db, terminal, mailbox) : null
    if (notRead) {
      return notRead
    }
    const refusal = this.deliveryRefusal(terminal.ptyId)
    if (refusal === 'no-terminal') {
      return null
    }
    const pty = this.ptysById.get(terminal.ptyId)
    if (
      isMailboxTerminalTakingInput(terminal) ||
      (pty &&
        isStatuslessPty(pty) &&
        hasQuietAntigravityComposer(pty, this.antigravityMailAdmissionDeps()))
    ) {
      return refusal
    }
    // Without live status, only holds Orca read on screen or from the agent stay true once status arrives.
    return refusal && CORROBORATED_HOLDS.has(refusal.kind)
      ? refusal
      : { kind: 'unverified', terminal: terminal.handle }
  }

  /** Whether a waiting `check --wait` takes mail of this type stored for this mailbox, as arrival would. */
  hasMessageWaiterFor(mailbox: string, messageType: string): boolean {
    return [...(this.messageWaiters.get(mailbox) ?? [])].some(
      (waiter) => !waiter.typeFilter || waiter.typeFilter.includes(messageType)
    )
  }

  private deliveryRefusal(ptyId: string): MailboxDeliveryHold | 'no-terminal' | null {
    const pty = this.ptysById.get(ptyId)
    if (!pty) {
      return 'no-terminal'
    }
    // Why: Agent Sleep is stopping this agent; its mail waits for the slept-agent wake, not this process.
    if (this.intentionalPtyStops.isReversibleStopInFlight(ptyId)) {
      return {
        kind: 'asleep',
        agentName: tuiAgentDisplayName(this.getPaneTerminalAgent(ptyId) ?? '') ?? 'The agent',
        openTab: true,
        waking: true
      }
    }
    const hold = this.ptyDeliveryHold(ptyId)
    if (hold) {
      return { kind: hold }
    }
    const { verdict, readScreenInputVeto } = this.deliveryTuiVerdict(pty)
    return terminalDeliveryRefusal({
      verdict,
      recognizedAgent: !!this.getPaneTerminalAgent(ptyId),
      readScreenInputVeto
    })
  }

  private deliveryTuiVerdict(pty: RuntimePtyWorktreeRecord) {
    const evidence = ptyTuiIdleEvidence(this.tuiIdleEvidenceSource, pty, () =>
      readTerminalWaitText(pty)
    )
    // Why no blocked reader: a refusal here re-arms a recheck that a lingering tail prompt
    // would spin, so delivery keeps its own, blocked-blind, reading of the same ranking.
    const verdict = evaluateTuiIdle({ ...evidence, readTailBlockedReason: () => null })
    return { verdict, readScreenInputVeto: evidence.readScreenInputVeto }
  }

  /** An unsent draft would be submitted with the injected text; the cap bounds an abandoned or misread one.
   *  Typed text only: an agent's dim prompt suggestion is not the user's draft (#38015). */
  private ptyDeliveryHold(ptyId: string): 'prompt' | 'draft' | 'restoring' | null {
    if (this.isPtyAwaitingUserInput(ptyId)) {
      return 'prompt'
    }
    const facts = this.terminalRunFacts
    const lastTypedAt = facts.readLastTypedInputAt(ptyId)
    if (lastTypedAt !== null && Date.now() - lastTypedAt < ACTIVE_TYPING_HOLD_MS) {
      return 'draft'
    }
    const state = this.readWholeScreenModel(ptyId)
    const draft = !!state && this.hasComposerDraft(ptyId, state.emulator.getCursorLineContext())
    const typedAt = facts.readLastDrivingInputAt(ptyId)
    const heldNoticeAt = facts.readHeldMailNoticeAt(ptyId)
    // A held mailbox notice is a draft Orca typed: no later notice is typed over it.
    const drivingInputAt =
      typedAt === null || heldNoticeAt === null
        ? (typedAt ?? heldNoticeAt)
        : Math.max(typedAt, heldNoticeAt)
    const unattributed = drivingInputAt === null && facts.readProcessStartedAt(ptyId) === null
    // Why: main saw every input to a process it started, so with no typing there the draft is Orca's
    // launch text; a process it attached to, as after a restart, may hold one typed before, which a
    // screen still restoring cannot rule out yet.
    const restoring = !state && this.headlessHydrationState.get(ptyId) === 'pending'
    const unattributedSince = facts.noteUnattributedDraft(
      ptyId,
      unattributed && (draft || restoring)
    )
    const holdSince = drivingInputAt ?? unattributedSince
    const holding =
      (draft || (unattributed && restoring)) &&
      holdSince !== null &&
      Date.now() - holdSince <= USER_INPUT_HOLD_CAP_MS
    return holding ? (draft ? 'draft' : 'restoring') : null
  }

  // Why: OpenCode, Pi, and Antigravity use custom or ASCII `>` composers outside `❯`/`›`/`»`.
  private hasComposerDraft(ptyId: string, context: TerminalCursorContext | null): boolean {
    const agent = this.getPaneTerminalAgent(ptyId)
    if (context && (agent === 'opencode' || agent === 'opencode2')) {
      return openCodeComposerHoldsDraft(context)
    }
    if (context && agent === 'pi') {
      return piComposerHoldsDraft(context)
    }
    if (context && agent === 'antigravity') {
      return antigravityComposerHoldsDraft(context)
    }
    return !!readTerminalComposerTypedText(context)
  }

  protected getAdoptedPtyExplicitIdleStatus(pty: RuntimePtyWorktreeRecord): AgentStatus | null {
    const title = pty.lastOscTitle ?? this.getAdoptedPtyTitle(pty)
    return title ? detectExplicitIdleStatusFromTitle(title) : null
  }

  protected getAdoptedPtyTitle(pty: RuntimePtyWorktreeRecord): string | null {
    for (const leaf of this.leaves.values()) {
      if (leaf.ptyId !== pty.ptyId) {
        continue
      }
      const title = leaf.paneTitle ?? this.tabs.get(leaf.tabId)?.title
      if (!title) {
        continue
      }
      return title
    }
    return null
  }
}
