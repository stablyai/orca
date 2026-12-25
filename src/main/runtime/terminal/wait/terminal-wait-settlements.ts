import { OrcaRuntimeWithBuildPtyTerminalSummary } from '../query/pty-terminal-summary'
import { TerminalDeliveryRecheck } from './terminal-delivery-recheck'
import { WorkerStopInputQueue } from '../stop/worker-stop-input-queue'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import {
  buildPtyTerminalWaitBlockedResult,
  buildPtyTerminalWaitExitError,
  buildPtyTerminalWaitResult
} from './terminal-wait-results'
import { isCursorInAgentComposer } from '../input/agent-composer-draft-reader'
import type { TerminalTurnStops } from '../stop/terminal-turn-stops'
import { refusesAntigravityTurnStopScreen } from '../stop/terminal-turn-stop-antigravity'
import { readTerminalWaitText } from './terminal-wait-tail-state'
import { evaluateTuiIdle } from './tui-idle-evidence'
import { AntigravityMailAnnouncementDismissals } from './antigravity-mail-announcement-dismiss'
import {
  isPaneTakingMail,
  prepareStatuslessMailForDelivery
} from './statusless-agent-mail-readiness'
import type { DeferredReservedTypesByMailbox } from '../../orchestration/mailbox/terminal-pointer/mailbox-pointer-state'
import { rankTerminalDeliveryRefusal, settlesForMidTurnInput } from './terminal-delivery-refusal'
import { ptyTuiIdleEvidence } from './tui-idle-evidence-source'
import { evaluatePtyDeliveryHold, type PtyDeliveryHold } from './terminal-delivery-hold'
import { isMailboxTerminalTakingInput } from '../../orchestration/mailbox/routing/mailbox-owner'
import {
  classifyTerminalMailboxHold,
  isPermanentlyUnreadableHold,
  type ImmediateDeliveryHold,
  type MailboxDeliveryHold
} from '../../orchestration/mailbox/delivery-hold/mailbox-delivery-hold'
import { tuiAgentDisplayName } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { receiptMailboxOwnershipHold } from '../../orchestration/mailbox/delivery-hold/receipt-mailbox-ownership'

type Reserved = DeferredReservedTypesByMailbox
export type DeliveryRefusal = MailboxDeliveryHold | 'no-terminal' | null

export abstract class OrcaRuntimeWithResolveExitWaiters extends OrcaRuntimeWithBuildPtyTerminalSummary {
  protected readonly deliveryRecheck = new TerminalDeliveryRecheck({
    readTextOutputAt: (ptyId) => this.ptysById.get(ptyId)?.lastTextOutputAt,
    readOutputClockAt: (ptyId) => this.reattachedAgentStatus.readOutputClockAt(ptyId),
    subscribeToData: (ptyId, listener) => this.subscribeToTerminalData(ptyId, listener),
    requestRepaint: (ptyId) => this.reattachedAgentStatus.requestRepaint(ptyId),
    requestProviderScreen: (ptyId, onScreen) =>
      this.trustedScreens.requestForDelivery(ptyId, onScreen),
    hasDeliverableMail: (ptyId, reserved) => this.hasDeliverableMailForPty(ptyId, reserved),
    getHold: (ptyId) => this.ptyDeliveryHold(ptyId),
    deliver: (ptyId, reserved) => this.deliverPendingMessagesForPty(ptyId, reserved)
  })
  readonly workerStopInput = new WorkerStopInputQueue({
    getPtyId: (handle) => this.getTerminalPtyIdForHandle(handle),
    inputHolds: () => this.terminalInputHolds,
    runFacts: () => this.terminalRunFacts,
    pointerDelivery: () => this.orchestrationMailboxPointerDelivery,
    hasPendingPointer: (ptyId) =>
      this._orchestrationDb?.mailboxPointers.hasPendingMailboxPointerForPty(ptyId),
    deliverMail: (ptyId) => this.deliverPendingMessagesForPty(ptyId)
  })

  private readonly antigravityMailDismissals = new AntigravityMailAnnouncementDismissals(this)

  protected resolvePtyExitWaiters(pty: RuntimePtyWorktreeRecord, ptyId: string): void {
    this.deliveryRecheck.clear(ptyId)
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
  deliverPendingMessagesForHandle(handle: string, reservedTypes?: ReadonlySet<string>): void {
    try {
      const terminal = this.orchestrationMailboxDeliveryTarget.resolveTerminal(handle)
      if (terminal) {
        const mailboxHandle =
          this.orchestrationMailboxOwner.resolve(terminal, handle, { routeDirectMail: false }) ??
          handle
        const reservedByMailbox = new Map([[mailboxHandle, reservedTypes]])
        prepareStatuslessMailForDelivery(terminal.ptyId, this.statuslessMailAdmissionDeps(), {
          freshTrigger: true,
          reservedByMailbox,
          onIdentified: (merged) => this.deliverPendingMessagesForPty(terminal.ptyId, merged)
        })
      }
    } catch {
      // Delivery below retains its existing recovery for an unreadable target.
    }
    this.restoredMailRedrive.taken(handle)
    this.orchestrationMailboxNotifications.deliverForHandle(handle, reservedTypes)
  }

  protected deliverPendingMessagesForPty(ptyId: string, reservedByMailbox?: Reserved): void {
    // A PTY edge (title/exit-disproof) retries parked mail without lifting its parked reservations.
    const effectiveReserved = reservedByMailbox ?? this.deliveryRecheck.getReserved(ptyId)
    prepareStatuslessMailForDelivery(ptyId, this.statuslessMailAdmissionDeps(), {
      freshTrigger: false,
      reservedByMailbox: effectiveReserved,
      onIdentified: (merged) => this.deliverPendingMessagesForPty(ptyId, merged)
    })
    const terminal = this.mailboxTerminals.forPty(ptyId)
    if (!terminal) {
      return
    }
    const resumed = this.orchestrationMailboxPointerDelivery.resumeDeferredEnter(
      terminal,
      () => this.deliveryRecheck.clear(ptyId),
      () => this.deliveryRecheck.arm(ptyId, effectiveReserved)
    )
    if (
      resumed === 'none' &&
      isMailboxTerminalTakingInput(terminal) &&
      this.checkDeliverySettledAndArmRecheck(ptyId, effectiveReserved, true) === true
    ) {
      this.orchestrationMailboxNotifications.deliverForTerminal(terminal, effectiveReserved)
    }
  }

  /** A statusless Kimi's turn end reaches no title or OSC 7501 edge, so its hook offers the mail. */
  protected offerMailAtKimiTurnEnd(ptyId?: string): void {
    if (ptyId && this.tuiIdleEvidenceSource.getHookTurn?.(ptyId, 'kimi')?.state === 'done') {
      this.deliverPendingMessagesForPty(ptyId)
    }
  }

  protected hasDeliverableMailForPty(ptyId: string, reservedByMailbox?: Reserved): boolean {
    const terminal = this.mailboxTerminals.forPty(ptyId)
    return (
      !!terminal &&
      (this.orchestrationMailboxPointerDelivery.hasDeferredEnter(ptyId) ||
        this.orchestrationMailboxNotifications.hasDeliverableMail(terminal, reservedByMailbox))
    )
  }

  private statuslessMailAdmissionDeps() {
    return {
      getPty: (ptyId: string) => this.ptysById.get(ptyId),
      getController: () => this.ptyController,
      getPaneTerminalAgent: (ptyId: string) => this.getPaneTerminalAgent(ptyId),
      hostReadsForeground: (ptyId: string) =>
        this.launchedAgentHostProvesAgent(ptyId) || this.launchedAgentHostProvesShellAlone(ptyId),
      readCaughtUpRuledScreen: (ptyId: string) => this.terminalScreens.readCaughtUpRuled(ptyId),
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
        this.deliveryRecheck.arm(ptyId, reserved),
      armDeliveryRecheckOnQuietText: (ptyId: string, settled: boolean, reserved?: Reserved) =>
        this.deliveryRecheck.armOnQuietText(ptyId, settled, reserved),
      discoveryRetries: this.deliveryRecheck.discoveryRetries,
      dismissals: this.antigravityMailDismissals
    }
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
    const takingInput = t !== null && isPaneTakingMail(t, pty, this.statuslessMailAdmissionDeps())
    let refusal = t ? this.deliveryRefusal(t.ptyId) : null
    if (!refusal && pty && this.mailForeground.hasUnprovenHookOwner(pty)) {
      refusal = this.mailForeground.readHeldHookOwner(pty.ptyId) && { kind: 'busy-program' }
    }
    return classifyTerminalMailboxHold(t, notRead, refusal, opts?.immediate === true, takingInput)
  }

  protected abstract readonly terminalTurnStops: TerminalTurnStops
  protected abstract isHookOnlyAntigravity(ptyId: string): boolean

  protected deliveryRefusal(ptyId: string, deliveryTakesOver = false): DeliveryRefusal {
    // Why first: Orca pressed this agent's Stop key, and its own typing waits for that turn to end.
    return this.ptysById.has(ptyId) &&
      this.terminalTurnStops.holds(ptyId, deliveryTakesOver && this.ptysById.get(ptyId)?.connected)
      ? { kind: 'stopping' }
      : this.refusalWithoutStop(ptyId)
  }

  // Esc would answer a prompt that ordinary mail can skip.
  protected refusesTurnStop(ptyId: string, requireCaughtUpScreen = true): boolean {
    const pty = this.ptysById.get(ptyId)
    if (!pty) {
      return true
    }
    const refusal = this.refusalWithoutStop(ptyId)
    const blocked =
      this.getPaneTerminalAgent(ptyId) === 'antigravity'
        ? refusesAntigravityTurnStopScreen({
            refusalKind: refusal && refusal !== 'no-terminal' ? refusal.kind : refusal,
            caughtUpLines: this.trustedScreens.read(ptyId)?.lines ?? null,
            readRuledLines: () => this.terminalScreens.readRuled(ptyId)?.lines ?? null,
            isSynchronizedOutput:
              !!this.terminalScreens.wholeModel(ptyId)?.emulator.isSynchronizedOutput,
            hookOnly: this.isHookOnlyAntigravity(ptyId),
            requireCaughtUpScreen
          })
        : refusal !== null
    return (
      blocked ||
      ptyTuiIdleEvidence(this.tuiIdleEvidenceSource, pty, () =>
        readTerminalWaitText(pty)
      ).readTailBlockedReason() !== null
    )
  }

  /** What holds mail apart from a pressed Stop. */
  private refusalWithoutStop(ptyId: string): DeliveryRefusal {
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
    const agent = this.mailForeground.getRecipientAgent(ptyId)
    const hold = this.ptyDeliveryHold(ptyId, agent)
    if (hold) {
      return { kind: hold }
    }
    // Why the cursor: a wrapper and a program that merely runs the agent look alike to the process
    // table, so a hook-named agent takes mid-turn mail only while its own composer is in front.
    const paneAgent = this.getPaneTerminalAgent(ptyId)
    const recognized =
      paneAgent !== null ||
      (agent !== null &&
        !this.mailForeground.isHookOwnerStillUnproven(ptyId) &&
        isCursorInAgentComposer(this.readCaughtUpCursor(ptyId), agent))
    return rankTerminalDeliveryRefusal(this.tuiIdleEvidenceSource, pty, recognized, paneAgent)
  }

  protected ptyDeliveryHold(
    ptyId: string,
    agent = this.mailForeground.getRecipientAgent(ptyId)
  ): PtyDeliveryHold {
    return evaluatePtyDeliveryHold({
      ptyId,
      screenHold: this.terminalInputHolds.readForDelivery(ptyId, agent),
      facts: this.terminalRunFacts,
      state: this.terminalScreens.wholeModel(ptyId),
      hydrationPending: this.headlessHydrationState.get(ptyId) === 'pending',
      agent,
      providerHasDraft: this.unsentComposerText.providerScreenHasDraft(ptyId, agent),
      providerHoldsTypedText: () => this.unsentComposerText.isHeld(ptyId),
      showsOwnMailNotice: () => {
        const notice = this.terminalRunFacts.readTypedMailNotice(ptyId)
        return (
          notice !== null &&
          this.heldPromptDrafts.verifyDeferredMailPointer(ptyId, notice) === 'matched'
        )
      }
    })
  }
}
