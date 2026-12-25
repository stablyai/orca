import {
  OrcaRuntimeWithResolveExitWaiters,
  type DeliveryRefusal
} from '../wait/terminal-wait-settlements'
import {
  TerminalTurnStops,
  type TerminalTurnStopLease,
  type TerminalTurnStopTarget
} from './terminal-turn-stops'
import { agentTurnStopWrite } from '../../../../shared/terminal/input/agent-smart-keys'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import {
  INTERRUPT_UNAVAILABLE,
  type SendInterruptStatus
} from '../../../../shared/rpc-contract/orchestration/orchestration-params'
import { isEquivalentPaneKey } from '../../orchestration/db/pane-key-match'
import { readExactAgentForeground } from '../wait/launched-agent-foreground'
import { messageTypeHasOrchestrationWaiter } from '../../orchestration/mailbox/terminal-pointer/mailbox-pointer-eligibility'
import { writeOrchestrationPointerWithSettlement } from '../../orchestration/mailbox/terminal-pointer/mailbox-pointer-pty-write'
import type { WriteSettlement } from '../../../../shared/terminal/pty/lifecycle/pty-write-settlement'
import { readTerminalWaitText } from '../wait/terminal-wait-tail-state'
import { ptyTuiIdleEvidence } from '../wait/tui-idle-evidence-source'
import {
  refusesAntigravityTurnStopScreen,
  selectTurnStopHookStart
} from './terminal-turn-stop-antigravity'
import type { DeferredReservedTypesByMailbox } from '../../orchestration/mailbox/terminal-pointer/mailbox-pointer-state'

/** The interrupted send: the Dispatch the sender named, and the mailbox routing stored the mail in. */
type TurnStopRoute = { addressed: string; mailbox: string }
type ArmedTurnStop = {
  route: TurnStopRoute
  target: TerminalTurnStopTarget
  lease: TerminalTurnStopLease
}

export abstract class OrcaRuntimeWithTerminalTurnStops extends OrcaRuntimeWithResolveExitWaiters {
  protected readonly terminalTurnStops = new TerminalTurnStops({
    observeTurn: (target) => this.observeTerminalTurn(target),
    redeliver: (target) => this.redeliverAfterTurnStop(target),
    repoint: (mailbox) => this.mailPointerRepointScheduler.schedule(mailbox)
  })

  hasMessageWaiterFor(mailbox: string, messageType: string): boolean {
    return messageTypeHasOrchestrationWaiter(this.messageWaiters.get(mailbox), messageType)
  }

  /** Edge-driven delivery rechecks once when quiet evidence may settle without another PTY edge. */
  protected checkDeliverySettledAndArmRecheck(
    ptyId: string,
    reserved?: DeferredReservedTypesByMailbox,
    deliveryTakesOver = false
  ): boolean | 'stopping' {
    const refusal = this.deliveryRefusal(ptyId, deliveryTakesOver)
    if (refusal === null) {
      this.deliveryRecheck.clear(ptyId)
      return true
    }
    // A Stop's hold redelivers when it ends; a recheck meanwhile would only refuse again.
    if (refusal === 'no-terminal' || refusal.kind !== 'stopping') {
      this.deliveryRecheck.arm(ptyId, reserved)
      return false
    }
    return 'stopping'
  }

  protected override deliveryRefusal(ptyId: string, deliveryTakesOver = false): DeliveryRefusal {
    // Why first: Orca pressed this agent's Stop key, and its own typing waits for that turn to end.
    return this.ptysById.has(ptyId) &&
      this.terminalTurnStops.holds(ptyId, deliveryTakesOver && this.ptysById.get(ptyId)?.connected)
      ? { kind: 'stopping' }
      : super.deliveryRefusal(ptyId)
  }

  private isHookOnlyAntigravity(ptyId: string): boolean {
    return (
      this.getPaneTerminalAgent(ptyId) === 'antigravity' &&
      (this.ptyTitleTrackersByPtyId.get(ptyId)?.programActivity ?? null) === null
    )
  }

  // Esc would answer a prompt that ordinary mail can skip.
  private refusesTurnStop(ptyId: string, requireCaughtUpScreen = true): boolean {
    const pty = this.ptysById.get(ptyId)
    if (!pty) {
      return true
    }
    const refusal = super.deliveryRefusal(ptyId)
    const blocked =
      this.getPaneTerminalAgent(ptyId) === 'antigravity'
        ? refusesAntigravityTurnStopScreen({
            refusalKind: refusal && refusal !== 'no-terminal' ? refusal.kind : refusal,
            caughtUpLines: this.readCurrentTrustedScreen(ptyId)?.lines ?? null,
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

  // Arm before nudging so the pointer waits for the stopped turn.
  interruptTerminalWorkerAndNudge(
    send: TurnStopRoute & { takenByWaiter: boolean },
    nudge: () => void
  ): SendInterruptStatus {
    const stop = send.takenByWaiter ? null : this.tryArmTerminalTurnStop(send)
    nudge()
    if (!stop) {
      return INTERRUPT_UNAVAILABLE
    }
    void this.pressTerminalTurnStop(stop).catch(() =>
      stop.lease.release(this.getPaneTerminalAgent(stop.target.ptyId) === 'antigravity')
    )
    return 'stop requested'
  }

  /** The ordinary pass for the PTY, as a refusal's recheck runs it; only a PTY already gone sends
   *  the mailbox through its current owner. Nothing parked behind the hold, so nothing is taken. */
  private redeliverAfterTurnStop(target: TerminalTurnStopTarget): boolean {
    const pty = this.ptysById.get(target.ptyId)
    if (!pty) {
      this.deliverPendingMessagesForHandle(target.mailbox)
      return true
    }
    if (!pty.connected) {
      return false
    }
    this.deliverPendingMessagesForPty(target.ptyId)
    return true
  }

  /** The PTY exited or was pruned: its hold ends and its mail is retried through the current owner. */
  protected retireTerminalTurnStop(ptyId: string): void {
    this.terminalTurnStops.retire(ptyId)
  }

  // The mail is committed; a failed read only costs the Stop.
  private tryArmTerminalTurnStop(route: TurnStopRoute): ArmedTurnStop | null {
    try {
      const target = this.resolveTurnStopTarget(route)
      const turn = target && this.observeTerminalTurn(target)
      // Repeats within one turn stop here, before the SQL and screen reads below.
      if (
        !target ||
        !turn ||
        this.terminalTurnStops.isSpent(target.ptyId, turn) ||
        !this.ownsTurnStopMailbox(target) ||
        !this.mayPressTerminalTurnStop(target, false)
      ) {
        return null
      }
      const lease = this.terminalTurnStops.arm(target, turn)
      return lease ? { route, target, lease } : null
    } catch {
      return null
    }
  }

  // Require a visible pane so proving the foreground agent never needs a scan.
  private resolveTurnStopTarget(route: TurnStopRoute): TerminalTurnStopTarget | null {
    const { addressed, mailbox } = route
    const dispatchId = addressed.startsWith('dispatch:') ? addressed.slice('dispatch:'.length) : ''
    const dispatch = dispatchId ? this._orchestrationDb?.getDispatchContextById(dispatchId) : null
    const handle = dispatch?.assignee_handle
    const paneKey = dispatch?.assignee_pane_key
    const ptyId = handle ? this.getTerminalPtyIdForHandle(handle) : null
    if (
      dispatch?.status !== 'dispatched' ||
      !handle ||
      !paneKey ||
      !ptyId ||
      this.getLeavesForPty(ptyId).length === 0 ||
      !this.canProveAgentInFront(ptyId)
    ) {
      return null
    }
    const submit = this.resolveOrchestrationPointerSubmitTarget(ptyId)
    const pty = this.ptysById.get(ptyId)
    const hookStartedAt = this.hookTurnStart(
      { ptyId, handle, paneKey },
      pty?.lastAgentStatusWorkingStartedAtEpochMs ?? null
    )
    if (
      !submit ||
      submit.terminal.handle !== handle ||
      submit.processIncarnation !== dispatch.process_incarnation ||
      !submit.terminal.paneKeys.some((key) => isEquivalentPaneKey(key, paneKey)) ||
      hookStartedAt === false
    ) {
      return null
    }
    const { processIncarnation } = submit
    return { ptyId, handle, paneKey, mailbox, processIncarnation, hookStartedAt }
  }

  /** The PTY reads the mailbox the mail was stored in (a nested Run's, when routing moved it there). */
  private ownsTurnStopMailbox(target: TerminalTurnStopTarget): boolean {
    const terminal = this.mailboxTerminals.forPty(target.ptyId)
    const owner = this.orchestrationMailboxOwner
    return (
      !!terminal &&
      owner.resolve(terminal, undefined, { routeDirectMail: false }) === target.mailbox
    )
  }

  // Windows can't prove an agent in front; a local owner without foreground observation would list
  // every session to answer.
  private canProveAgentInFront(ptyId: string): boolean {
    return (
      this.launchedAgentHostProvesAgent(ptyId) &&
      (!!this.ptysById.get(ptyId)?.connectionId ||
        this.ptyController?.supportsForegroundObservation?.(ptyId) === true)
    )
  }

  /** Main agent's turn start from its fresh hook row: null if none for this turn, false if not working or missing in hook-only mode. */
  private hookTurnStart(
    t: Pick<TerminalTurnStopTarget, 'ptyId' | 'handle' | 'paneKey'>,
    turnStartedAt: number | null
  ) {
    return selectTurnStopHookStart({
      ...t,
      turnStartedAt,
      hookOnlyAntigravity: this.isHookOnlyAntigravity(t.ptyId),
      rawRows: this.publicPaneStatusFn?.(t.paneKey) ?? []
    })
  }

  /** The running turn's identity from keyed facts alone (no screen or snapshot read); null when the
   *  agent is not working in it. A changed hook turn start is a turn replaced under a working title. */
  private observeTerminalTurn(target: TerminalTurnStopTarget): string | null {
    const pty = this.ptysById.get(target.ptyId)
    if (!pty?.connected || !pty.incarnationId) {
      return null
    }
    const hookOnly = target.hookStartedAt !== null && this.isHookOnlyAntigravity(target.ptyId)
    const turnStartedAt = hookOnly
      ? target.hookStartedAt
      : pty.lastAgentStatusObservedLive && pty.lastAgentStatus === 'working'
        ? (pty.lastAgentStatusWorkingStartedAtEpochMs ?? null)
        : null
    if (turnStartedAt === null) {
      return null
    }
    const hookStartedAt = this.hookTurnStart(target, turnStartedAt)
    // A row first seen after arming joins the turn; one that ends or restarts it ends the hold.
    if (
      hookStartedAt === false ||
      (target.hookStartedAt !== null && hookStartedAt !== target.hookStartedAt)
    ) {
      return null
    }
    return [
      pty.incarnationId,
      this.getPtyLifecycleGeneration(target.ptyId),
      this.agentPromptLifecycleByPtyId.get(target.ptyId)?.workingSequence ?? 0,
      turnStartedAt
    ].join('|')
  }

  /** Esc reaches only the turn itself: no input may be queued in it (a stopped turn hands queued
   *  input back to the composer as a draft), so the turn must have started at rest after the last
   *  input; a permission answered mid-turn restarts the working clock without ending the turn. */
  private mayPressTerminalTurnStop(
    target: TerminalTurnStopTarget,
    requireCaughtUpScreen = true
  ): boolean {
    const pty = this.ptysById.get(target.ptyId)
    const hookOnlyAgy = this.isHookOnlyAntigravity(target.ptyId)
    const startedAt = hookOnlyAgy
      ? target.hookStartedAt
      : (pty?.lastAgentStatusWorkingStartedAtEpochMs ?? null)
    const lastInputAt = this.terminalRunFacts.readLastInputAt(target.ptyId)
    return (
      !!pty &&
      (hookOnlyAgy || !pty.lastAgentStatusEndedTurn) &&
      agentTurnStopWrite(this.getPaneTerminalAgent(target.ptyId)) !== null &&
      startedAt !== null &&
      (lastInputAt === null || lastInputAt < startedAt) &&
      !this.orchestrationMailboxPointerDelivery.hasFlight(target.ptyId) &&
      this._orchestrationDb?.hasPendingMailboxPointerForPty(target.ptyId) === false &&
      !this.refusesTurnStop(target.ptyId, requireCaughtUpScreen)
    )
  }

  /** One write, never retried: only a refused write proves no byte left, so only it ends the hold early;
   *  an unverifiable or rejected one keeps the deadline. Anything failing before the write releases. */
  private async pressTerminalTurnStop({ route, target, lease }: ArmedTurnStop): Promise<void> {
    const agent = this.getPaneTerminalAgent(target.ptyId)
    const key = agentTurnStopWrite(agent)
    // The agent itself must be in front: a shell, or a program the agent started, gets no Esc.
    let foreground =
      key && isTuiAgent(agent)
        ? await readExactAgentForeground(this, this.ptyController, target.ptyId, agent)
        : 'unknown'
    if (
      foreground === 'agent' &&
      agent === 'antigravity' &&
      !this.readCurrentTrustedScreen(target.ptyId)
    ) {
      await this.catchUpTrustedScreen(target.ptyId)
      foreground = await readExactAgentForeground(this, this.ptyController, target.ptyId, agent)
    }
    // Every binding is read again: the Dispatch, its mailbox or the turn may have moved meanwhile.
    const current = foreground === 'agent' ? this.resolveTurnStopTarget(route) : null
    if (
      !key ||
      !current ||
      current.ptyId !== target.ptyId ||
      current.processIncarnation !== target.processIncarnation ||
      // A hook turn that appeared or changed during the read may be a newer turn.
      current.hookStartedAt !== target.hookStartedAt ||
      !lease.holds() ||
      !this.ownsTurnStopMailbox(current) ||
      !this.mayPressTerminalTurnStop(current, true)
    ) {
      lease.release(agent === 'antigravity')
      return
    }
    // A stopped turn drops the check its pointer queued.
    this.orchestrationMailboxPointerDelivery.holds.forgetPty(target.ptyId)
    let settlement: WriteSettlement
    try {
      settlement = await writeOrchestrationPointerWithSettlement({
        ptyId: target.ptyId,
        data: key,
        controller: this.ptyController
      })
    } catch {
      return
    }
    if (settlement.outcome === 'refused') {
      lease.release()
    }
  }
}
