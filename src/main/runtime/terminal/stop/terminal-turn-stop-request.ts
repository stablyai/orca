import { OrcaRuntimeWithResolveExitWaiters } from '../wait/terminal-wait-settlements'
import {
  TerminalTurnStops,
  type TerminalTurnStopLease,
  type TerminalTurnStopTarget
} from './terminal-turn-stops'
import { agentTurnStopWrite } from '../../../../shared/terminal/input/agent-smart-keys'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import { isEquivalentPaneKey } from '../../orchestration/db/pane-key-match'
import { selectFreshExplicitAgentStatus } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { readExactAgentForeground } from '../wait/launched-agent-foreground'
import { writeOrchestrationPointerWithSettlement } from '../../orchestration/mailbox/terminal-pointer/mailbox-pointer-pty-write'
import type { WriteSettlement } from '../../../../shared/terminal/pty/lifecycle/pty-write-settlement'

type ArmedTurnStop = { target: TerminalTurnStopTarget; lease: TerminalTurnStopLease }

/** `send --interrupt` to a terminal worker: ordinary mail, plus the agent's own Stop key pressed once
 *  when every keyed fact says the worker is mid-turn and Orca could type to it now. */
export abstract class OrcaRuntimeWithTerminalTurnStops extends OrcaRuntimeWithResolveExitWaiters {
  protected readonly terminalTurnStops = new TerminalTurnStops({
    observeTurn: (target) => this.observeTerminalTurn(target),
    redeliver: (ptyId) => this.deliverPendingMessagesForPty(ptyId),
    repoint: (mailbox) => this.mailPointerRepointScheduler.schedule(mailbox)
  })

  /** Run after the mail commits, in the same stack. The hold is armed before the nudge, so the
   *  nudge's pointer waits for the stopped turn; anything unproven sends ordinary mail alone. */
  interruptTerminalWorkerAndNudge(
    mailbox: string,
    takenByWaiter: boolean,
    nudge: () => void
  ): void {
    const stop = takenByWaiter ? null : this.tryArmTerminalTurnStop(mailbox)
    nudge()
    if (stop) {
      void this.pressTerminalTurnStop(stop.target, stop.lease).catch(() => stop.lease.release())
    }
  }

  /** The PTY exited or was pruned: its hold ends and its mail is retried through the current owner. */
  protected retireTerminalTurnStop(ptyId: string): void {
    this.terminalTurnStops.retire(ptyId)
  }

  /** The agent in a worker's terminal, which decides its Stop key; null when no live terminal names one. */
  getTerminalWorkerAgent(handle: string): TerminalAgent | null {
    try {
      return this.getPaneTerminalAgent(this.getTerminalPtyIdForHandle(handle))
    } catch {
      return null
    }
  }

  /** The running turn's identity from keyed facts alone (no screen or snapshot read); null when the
   *  agent is not working in it. The hook's main-agent start catches a turn replaced under a working title. */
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
    const hook = selectFreshExplicitAgentStatus({
      handle: target.handle,
      paneKey: target.paneKey,
      hookRows: this.publicPaneStatusFn?.(target.paneKey) ?? []
    })
    return [
      pty.incarnationId,
      this.getPtyLifecycleGeneration(target.ptyId),
      this.agentPromptLifecycleByPtyId.get(target.ptyId)?.workingSequence ?? 0,
      pty.lastAgentStatusWorkingStartedAtEpochMs,
      hook?.mainAgentWorkingStartedAt ?? 'none'
    ].join('|')
  }

  // The mail is committed; a failed read only costs the Stop.
  private tryArmTerminalTurnStop(mailbox: string): ArmedTurnStop | null {
    try {
      return this.armTerminalTurnStop(mailbox)
    } catch {
      return null
    }
  }

  /** Keyed reads only. The Dispatch's own assignee, pane and process must be the terminal the
   *  mailbox's pointer goes to now; a pane no window shows would need a scan to prove that. */
  private armTerminalTurnStop(mailbox: string): ArmedTurnStop | null {
    const dispatchId = mailbox.startsWith('dispatch:') ? mailbox.slice('dispatch:'.length) : ''
    const dispatch = dispatchId ? this._orchestrationDb?.getDispatchContextById(dispatchId) : null
    const handle = dispatch?.assignee_handle
    const paneKey = dispatch?.assignee_pane_key
    const ptyId = handle ? this.getTerminalPtyIdForHandle(handle) : null
    if (
      dispatch?.status !== 'dispatched' ||
      !handle ||
      !paneKey ||
      !ptyId ||
      this.getLeavesForPty(ptyId).length === 0
    ) {
      return null
    }
    const submit = this.resolveOrchestrationPointerSubmitTarget(ptyId)
    if (
      !submit ||
      submit.terminal.handle !== handle ||
      submit.processIncarnation !== dispatch.process_incarnation ||
      !submit.terminal.paneKeys.some((key) => isEquivalentPaneKey(key, paneKey)) ||
      this.orchestrationMailboxOwner.resolve(submit.terminal, undefined, {
        routeDirectMail: false
      }) !== mailbox
    ) {
      return null
    }
    const target = {
      ptyId,
      handle,
      paneKey,
      mailbox,
      processIncarnation: submit.processIncarnation
    }
    const turn = this.observeTerminalTurn(target)
    if (!turn || !this.mayPressTerminalTurnStop(ptyId)) {
      return null
    }
    const lease = this.terminalTurnStops.arm(target, turn)
    return lease ? { target, lease } : null
  }

  /** Esc reaches only the turn itself: no pointer of Orca's or input of anyone's may be queued in it,
   *  since a stopped turn hands queued input back to the composer as a draft. */
  private mayPressTerminalTurnStop(ptyId: string): boolean {
    const startedAt = this.ptysById.get(ptyId)?.lastAgentStatusWorkingStartedAtEpochMs ?? null
    const lastInputAt = this.terminalRunFacts.readLastInputAt(ptyId)
    return (
      agentTurnStopWrite(this.getPaneTerminalAgent(ptyId)) !== null &&
      startedAt !== null &&
      (lastInputAt === null || lastInputAt < startedAt) &&
      !this.orchestrationMailboxPointerDelivery.hasFlight(ptyId) &&
      this._orchestrationDb?.hasPendingMailboxPointerForPty(ptyId) === false &&
      this.ordinaryDeliveryRefusal(ptyId) === null
    )
  }

  /** One write, never retried: only a refused write proves no byte left, so only it ends the hold early;
   *  an unverifiable or rejected one keeps the deadline. Anything failing before the write releases. */
  private async pressTerminalTurnStop(
    target: TerminalTurnStopTarget,
    lease: TerminalTurnStopLease
  ): Promise<void> {
    const agent = this.getPaneTerminalAgent(target.ptyId)
    const key = agentTurnStopWrite(agent)
    // The agent itself must be in front: a shell, or a program the agent started, gets no Esc.
    const foreground =
      key && isTuiAgent(agent)
        ? await readExactAgentForeground(this, this.ptyController, target.ptyId, agent)
        : 'unknown'
    if (
      !key ||
      foreground !== 'agent' ||
      !lease.holds() ||
      this.resolveOrchestrationPointerSubmitTarget(target.ptyId)?.processIncarnation !==
        target.processIncarnation ||
      !this.mayPressTerminalTurnStop(target.ptyId)
    ) {
      lease.release()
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
