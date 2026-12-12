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
import { AntigravityMailAnnouncementDismissals } from './antigravity-mail-announcement-dismiss'
import {
  AntigravityDiscoveryRetries,
  hasQuietAntigravityComposer,
  isStatuslessPty,
  prepareAntigravityMailForDelivery
} from './antigravity-mail-readiness'
import {
  mergeDeferredReservedTypesByMailbox,
  type DeferredReservedTypesByMailbox
} from '../../orchestration/mailbox/terminal-pointer/mailbox-pointer-state'
import { settlesForMidTurnInput, terminalDeliveryRefusal } from './terminal-delivery-refusal'
import { ptyTuiIdleEvidence } from './tui-idle-evidence-source'
import { TUI_IDLE_QUIESCENCE_MS } from './terminal-idle-policy'
import { evaluatePtyDeliveryHold, typingPauseRemainingMs } from './terminal-delivery-hold'
import { isMailboxTerminalTakingInput } from '../../orchestration/mailbox/routing/mailbox-owner'
import { claudeTerminalPromptChannel } from '../../claude-terminal-prompt-channel'
import {
  classifyTerminalMailboxHold,
  isPermanentlyUnreadableHold,
  type ImmediateDeliveryHold,
  type MailboxDeliveryHold
} from '../../orchestration/mailbox/delivery-hold/mailbox-delivery-hold'
import { tuiAgentDisplayName } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { receiptMailboxOwnershipHold } from '../../orchestration/mailbox/delivery-hold/receipt-mailbox-ownership'

const DIALOG_HOLD_RECHECK_MS = 2000
type Reserved = DeferredReservedTypesByMailbox
export type DeliveryRefusal = MailboxDeliveryHold | 'no-terminal' | null

export abstract class OrcaRuntimeWithResolveExitWaiters extends OrcaRuntimeWithBindPtyIncarnationHandle {
  private readonly deliveryRecheckReservedByPtyId = new Map<string, Reserved | undefined>()
  private readonly antigravityDiscoveryRetries = new AntigravityDiscoveryRetries()
  private readonly antigravityMailDismissals = new AntigravityMailAnnouncementDismissals(this)

  protected resolvePtyExitWaiters(pty: RuntimePtyWorktreeRecord, ptyId: string): void {
    this.clearDeliveryRecheck(ptyId)
    this.antigravityMailDismissals.forget(ptyId)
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
        const mailboxHandle =
          this.orchestrationMailboxOwner.resolve(terminal, handle, { routeDirectMail: false }) ??
          handle
        const reservedByMailbox = new Map([[mailboxHandle, reservedTypes]])
        prepareAntigravityMailForDelivery(terminal.ptyId, this.antigravityMailAdmissionDeps(), {
          freshTrigger: true,
          reservedByMailbox,
          onIdentified: (merged) => this.deliverPendingMessagesForPty(terminal.ptyId, merged)
        })
      }
    } catch {
      // Delivery below retains its existing recovery for an unreadable target.
    }
    super.deliverPendingMessagesForHandle(handle, reservedTypes)
  }

  protected deliverPendingMessagesForPty(ptyId: string, reservedByMailbox?: Reserved): void {
    // A PTY edge (title/exit-disproof) retries parked mail without lifting its parked reservations.
    const effectiveReserved = reservedByMailbox ?? this.deliveryRecheckReservedByPtyId.get(ptyId)
    prepareAntigravityMailForDelivery(ptyId, this.antigravityMailAdmissionDeps(), {
      freshTrigger: false,
      reservedByMailbox: effectiveReserved,
      onIdentified: (merged) => this.deliverPendingMessagesForPty(ptyId, merged)
    })
    const terminal = this.getOrchestrationMailboxTerminal(ptyId)
    if (!terminal) {
      return
    }
    const resumed = this.orchestrationMailboxPointerDelivery.resumeDeferredEnter(
      terminal,
      () => this.clearDeliveryRecheck(ptyId),
      () => this.armDeliveryRecheck(ptyId, effectiveReserved)
    )
    if (
      resumed === 'none' &&
      isMailboxTerminalTakingInput(terminal) &&
      this.checkDeliverySettledAndArmRecheck(ptyId, effectiveReserved, true) === true
    ) {
      this.orchestrationMailboxNotifications.deliverForTerminal(terminal, effectiveReserved)
    }
  }

  private hasDeliverableMailForPty(ptyId: string, reservedByMailbox?: Reserved): boolean {
    const terminal = this.getOrchestrationMailboxTerminal(ptyId)
    return (
      !!terminal &&
      (this.orchestrationMailboxPointerDelivery.hasDeferredEnter(ptyId) ||
        this.orchestrationMailboxNotifications.hasDeliverableMail(terminal, reservedByMailbox))
    )
  }

  private antigravityMailAdmissionDeps() {
    return {
      getPty: (ptyId: string) => this.ptysById.get(ptyId),
      getController: () => this.ptyController,
      getPaneTerminalAgent: (ptyId: string) => this.getPaneTerminalAgent(ptyId),
      readCaughtUpRuledScreen: (ptyId: string) => this.readCaughtUpRuledScreen(ptyId),
      tuiIdleEvidenceSource: this.tuiIdleEvidenceSource,
      hasDeliverableMail: (ptyId: string, reserved?: Reserved) =>
        this.hasDeliverableMailForPty(ptyId, reserved),
      hasActiveFlight: (ptyId: string) => this.orchestrationMailboxPointerDelivery.hasFlight(ptyId),
      isPtyStopRequested: (ptyId: string) => this.isPtyStopRequested(ptyId),
      intentionalPtyStops: this.intentionalPtyStops,
      ptyDeliveryHold: (ptyId: string) => this.ptyDeliveryHold(ptyId),
      readLaunchedAgentForeground: this.readLaunchedAgentForeground.bind(this),
      refreshForegroundAgent: (ptyId: string) => this.ptyForegroundAgent.refresh(ptyId),
      isAgentSettledForDelivery: (ptyId: string) => this.isAgentSettledForDelivery(ptyId),
      markLiveIdleWithoutDelivering: (ptyId: string, title: string) =>
        void this.applyTrackedPtyTitle(ptyId, title, title, undefined, {
          statusOnly: true,
          status: 'idle',
          deliverPendingMail: false
        }),
      armDeliveryRecheck: (ptyId: string, reserved?: Reserved) =>
        this.armDeliveryRecheck(ptyId, reserved),
      discoveryRetries: this.antigravityDiscoveryRetries,
      dismissals: this.antigravityMailDismissals
    }
  }

  protected clearDeliveryRecheck(ptyId: string): void {
    const timer = this.deliveryRecheckTimersByPtyId.get(ptyId)
    if (timer) {
      clearTimeout(timer)
      this.deliveryRecheckTimersByPtyId.delete(ptyId)
    }
    this.deliveryRecheckReservedByPtyId.delete(ptyId)
    this.antigravityDiscoveryRetries.reset(ptyId)
  }

  protected override armDeliveryRecheck(ptyId: string, reserved?: Reserved): void {
    const armed = this.deliveryRecheckTimersByPtyId.has(ptyId)
    // Refusal can lift without another edge (hook deadlines, foreground recognition), but only waiting work needs the retry.
    if (!armed && !this.hasDeliverableMailForPty(ptyId, reserved)) {
      return
    }
    const prior = armed ? this.deliveryRecheckReservedByPtyId.get(ptyId) : undefined
    this.deliveryRecheckReservedByPtyId.set(
      ptyId,
      mergeDeferredReservedTypesByMailbox(prior, reserved)
    )
    if (armed) {
      return
    }
    // As a tui-idle wait does: a reattached idle agent prints nothing, so ask for the paint that settles it.
    this.requestReattachedRepaint(ptyId)
    this.requestDeliveryProviderScreen(ptyId, () => this.deliverPendingMessagesForPty(ptyId))
    // Schedule just beyond the quiet window and re-arm from fresher output if still streaming.
    const outputAt = this.readOutputClockAt(ptyId)
    const quietRemainingMs =
      outputAt === null ? 0 : TUI_IDLE_QUIESCENCE_MS - (Date.now() - outputAt)
    // A typing pause ends on its own; a dialog or draft lifts only when the user acts, so poll it slowly.
    const typing = typingPauseRemainingMs(this.terminalRunFacts, ptyId, this.viaChannel(ptyId))
    const delay =
      typing > 0
        ? typing + 50
        : this.ptyDeliveryHold(ptyId) !== null || quietRemainingMs <= 0
          ? DIALOG_HOLD_RECHECK_MS
          : quietRemainingMs + 50
    const timer = setTimeout(() => {
      this.deliveryRecheckTimersByPtyId.delete(ptyId)
      const deferredReserved = this.deliveryRecheckReservedByPtyId.get(ptyId)
      this.deliveryRecheckReservedByPtyId.delete(ptyId)
      // Delivery rechecks settlement first; the agent may have become busy again.
      this.deliverPendingMessagesForPty(ptyId, deferredReserved)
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

  readTerminalMailHold(mailbox: string): MailboxDeliveryHold | null
  readTerminalMailHold(
    mailbox: string,
    options: { immediate?: boolean; ownershipOnly?: boolean }
  ): ImmediateDeliveryHold | null
  readTerminalMailHold(
    mailbox: string,
    opts?: { immediate?: boolean; ownershipOnly?: boolean }
  ): ImmediateDeliveryHold | null {
    const t = this.orchestrationMailboxDeliveryTarget.resolveTerminal(mailbox)
    const raw =
      t && this._orchestrationDb
        ? receiptMailboxOwnershipHold(this._orchestrationDb, t, mailbox)
        : null
    const notRead = isPermanentlyUnreadableHold(raw) ? raw : null
    if (opts?.ownershipOnly) {
      return notRead
    }
    const pty = t ? this.ptysById.get(t.ptyId) : undefined
    const takingInput = Boolean(
      t &&
      (isMailboxTerminalTakingInput(t) ||
        (pty &&
          isStatuslessPty(pty) &&
          hasQuietAntigravityComposer(pty, this.antigravityMailAdmissionDeps())))
    )
    const refusal = t ? this.deliveryRefusal(t.ptyId) : null
    return classifyTerminalMailboxHold(t, notRead, refusal, opts?.immediate === true, takingInput)
  }

  protected deliveryRefusal(ptyId: string, _deliveryTakesOver = false): DeliveryRefusal {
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
    const readWait = () => readTerminalWaitText(pty)
    const evidence = ptyTuiIdleEvidence(this.tuiIdleEvidenceSource, pty, readWait)
    // Why no blocked reader or cursor-draft veto: a lingering tail prompt would spin rechecks, and
    // delivery runs `ptyDeliveryHold` first so its capped draft hold owns ready-lane draft checks.
    const verdict = evaluateTuiIdle({
      ...evidence,
      readTailBlockedReason: () => null,
      readComposerHoldsDraft: undefined
    })
    return { verdict, readScreenInputVeto: evidence.readScreenInputVeto }
  }

  private ptyDeliveryHold(ptyId: string) {
    return evaluatePtyDeliveryHold({
      ptyId,
      screenHold: this.readPtyDeliveryInputHold(ptyId),
      viaPromptChannel: this.viaChannel(ptyId),
      facts: this.terminalRunFacts,
      state: this.readWholeScreenModel(ptyId),
      hydrationPending: this.headlessHydrationState.get(ptyId) === 'pending',
      agent: this.getPaneTerminalAgent(ptyId),
      providerHasDraft: this.providerScreenHasComposerDraft(ptyId)
    })
  }

  /** Mail that goes through the agent's own prompt channel is never typed into the terminal. */
  private viaChannel(ptyId: string): boolean {
    return claudeTerminalPromptChannel(this.getOrchestrationMailboxTerminal(ptyId)) !== null
  }

  protected getAdoptedPtyExplicitIdleStatus(pty: RuntimePtyWorktreeRecord): AgentStatus | null {
    const title = pty.lastOscTitle ?? this.getAdoptedPtyTitle(pty)
    return title ? detectExplicitIdleStatusFromTitle(title) : null
  }

  protected getAdoptedPtyTitle(pty: RuntimePtyWorktreeRecord): string | null {
    for (const leaf of this.leaves.values()) {
      const title =
        leaf.ptyId === pty.ptyId ? (leaf.paneTitle ?? this.tabs.get(leaf.tabId)?.title) : null
      if (title) {
        return title
      }
    }
    return null
  }
}
