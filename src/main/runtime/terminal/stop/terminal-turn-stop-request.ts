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
import { selectFreshExplicitAgentStatus } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { readExactAgentForeground } from '../wait/launched-agent-foreground'
import { writeOrchestrationPointerWithSettlement } from '../../orchestration/mailbox/terminal-pointer/mailbox-pointer-pty-write'
import type { WriteSettlement } from '../../../../shared/terminal/pty/lifecycle/pty-write-settlement'
import { readTerminalWaitText } from '../wait/terminal-wait-tail-state'
import { ptyTuiIdleEvidence } from '../wait/tui-idle-evidence-source'
import { hasAntigravityWorkingComposerBox } from '../wait/antigravity-readiness-screen'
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
    return [...(this.messageWaiters.get(mailbox) ?? [])].some(
      (waiter) => !waiter.typeFilter || waiter.typeFilter.includes(messageType)
    )
  }

  /** Edge-driven delivery rechecks once when quiet evidence may settle without another PTY edge. */
  protected checkDeliverySettledAndArmRecheck(
    ptyId: string,
    reserved?: DeferredReservedTypesByMailbox,
    deliveryTakesOver = false
  ): boolean | 'stopping' {
    const refusal = this.deliveryRefusal(ptyId, deliveryTakesOver)
    if (refusal === null) {
      this.clearDeliveryRecheck(ptyId)
      return true
    }
    // A Stop's hold redelivers when it ends; a recheck meanwhile would only refuse again.
    if (refusal === 'no-terminal' || refusal.kind !== 'stopping') {
      this.armDeliveryRecheck(ptyId, reserved)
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

  // Esc would answer a prompt that ordinary mail can skip.
  private refusesTurnStop(ptyId: string, requireCaughtUpScreen = true): boolean {
    const pty = this.ptysById.get(ptyId)
    if (!pty) {
      return true
    }
    const refusal = super.deliveryRefusal(ptyId)
    if (this.getPaneTerminalAgent(ptyId) === 'antigravity') {
      const caughtUp = this.readCurrentTrustedScreen(ptyId)
      // Allow a 1-chunk headless lag while arming (never mid DEC 2026 frame); pressTerminalTurnStop awaits catch-up before writing Esc.
      const lagBypass =
        !requireCaughtUpScreen &&
        caughtUp === null &&
        refusal !== null &&
        refusal !== 'no-terminal' &&
        refusal.kind === 'unsettled' &&
        !this.readWholeScreenModel(ptyId)?.emulator.isSynchronizedOutput
      if (refusal !== null && !lagBypass) {
        return true
      }
      const screen = caughtUp ?? (lagBypass ? this.readRuledScreen(ptyId) : null)
      if (!screen || !hasAntigravityWorkingComposerBox(screen.lines)) {
        return true
      }
    } else if (refusal !== null) {
      return true
    }
    return (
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
    void this.pressTerminalTurnStop(stop).catch(() => stop.lease.release())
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
        !this.mayPressTerminalTurnStop(target.ptyId, false)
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
    const turnStartedAt = this.ptysById.get(ptyId)?.lastAgentStatusWorkingStartedAtEpochMs
    const hookStartedAt = turnStartedAt ? this.hookTurnStart(handle, paneKey, turnStartedAt) : false
    // Antigravity titles carry conversation summaries, so require a working hook or live OSC 7501 working.
    const lacksAntigravityTurnSignal =
      this.getPaneTerminalAgent(ptyId) === 'antigravity' &&
      hookStartedAt === null &&
      this.ptyTitleTrackersByPtyId.get(ptyId)?.programActivity !== 'working'
    if (
      !submit ||
      submit.terminal.handle !== handle ||
      submit.processIncarnation !== dispatch.process_incarnation ||
      !submit.terminal.paneKeys.some((key) => isEquivalentPaneKey(key, paneKey)) ||
      hookStartedAt === false ||
      lacksAntigravityTurnSignal
    ) {
      return null
    }
    const { processIncarnation } = submit
    return { ptyId, handle, paneKey, mailbox, processIncarnation, hookStartedAt }
  }

  /** The PTY reads the mailbox the mail was stored in (a nested Run's, when routing moved it there). */
  private ownsTurnStopMailbox(target: TerminalTurnStopTarget): boolean {
    const terminal = this.getOrchestrationMailboxTerminal(target.ptyId)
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

  /** The main agent's turn start from its fresh hook row: null with no row about this turn, false when
   *  a row since the turn began says it is not working (a prompt, or an end the title hasn't shown). */
  private hookTurnStart(
    handle: string,
    paneKey: string,
    turnStartedAt: number
  ): number | null | false {
    const hook = selectFreshExplicitAgentStatus({
      handles: [handle],
      paneKeys: [paneKey],
      hookRows: this.publicPaneStatusFn?.(paneKey) ?? []
    })
    if (hook?.status === 'working' && hook.mainAgentWorkingStartedAt !== null) {
      return hook.mainAgentWorkingStartedAt
    }
    return !hook || hook.updatedAt < turnStartedAt ? null : false
  }

  /** The running turn's identity from keyed facts alone (no screen or snapshot read); null when the
   *  agent is not working in it. A changed hook turn start is a turn replaced under a working title. */
  private observeTerminalTurn(target: TerminalTurnStopTarget): string | null {
    const pty = this.ptysById.get(target.ptyId)
    if (
      !pty?.connected ||
      !pty.lastAgentStatusObservedLive ||
      pty.lastAgentStatus !== 'working' ||
      !pty.incarnationId ||
      !pty.lastAgentStatusWorkingStartedAtEpochMs
    ) {
      return null
    }
    const turnStartedAt = pty.lastAgentStatusWorkingStartedAtEpochMs
    const hookStartedAt = this.hookTurnStart(target.handle, target.paneKey, turnStartedAt)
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
  private mayPressTerminalTurnStop(ptyId: string, requireCaughtUpScreen = true): boolean {
    const pty = this.ptysById.get(ptyId)
    const startedAt = pty?.lastAgentStatusWorkingStartedAtEpochMs ?? null
    const lastInputAt = this.terminalRunFacts.readLastInputAt(ptyId)
    return (
      !!pty &&
      !pty.lastAgentStatusEndedTurn &&
      agentTurnStopWrite(this.getPaneTerminalAgent(ptyId)) !== null &&
      startedAt !== null &&
      (lastInputAt === null || lastInputAt < startedAt) &&
      !this.orchestrationMailboxPointerDelivery.hasFlight(ptyId) &&
      this._orchestrationDb?.hasPendingMailboxPointerForPty(ptyId) === false &&
      !this.refusesTurnStop(ptyId, requireCaughtUpScreen)
    )
  }

  /** One write, never retried: only a refused write proves no byte left, so only it ends the hold early;
   *  an unverifiable or rejected one keeps the deadline. Anything failing before the write releases. */
  private async pressTerminalTurnStop({ route, target, lease }: ArmedTurnStop): Promise<void> {
    const agent = this.getPaneTerminalAgent(target.ptyId)
    const key = agentTurnStopWrite(agent)
    // The agent itself must be in front: a shell, or a program the agent started, gets no Esc.
    const foreground =
      key && isTuiAgent(agent)
        ? await readExactAgentForeground(this, this.ptyController, target.ptyId, agent)
        : 'unknown'
    if (foreground === 'agent' && agent === 'antigravity') {
      await this.catchUpTrustedScreen(target.ptyId)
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
      !this.mayPressTerminalTurnStop(target.ptyId, true)
    ) {
      lease.release(foreground === 'agent' && agent === 'antigravity')
      return
    }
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
