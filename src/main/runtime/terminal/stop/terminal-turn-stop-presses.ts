import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { agentTurnStopWrite } from '#shared/terminal/input/agent-smart-keys'
import type { WriteSettlement } from '#shared/terminal/pty/lifecycle/pty-write-settlement'
import { isEquivalentPaneKey } from '../../orchestration/db/pane-key-match'
import { writeOrchestrationPointerWithSettlement } from '../../orchestration/mailbox/terminal-pointer/mailbox-pointer-pty-write'
import type { AgentPromptLifecycles } from '../input/agent-prompt-lifecycles'
import type { TerminalInput, TerminalInputDeps } from '../input/terminal-input-contract'
import { readExactAgentForeground } from '../wait/launched-agent-foreground'
import type { LaunchedAgentForeground } from '../wait/launched-agent-foreground-verdict'
import { selectTurnStopHookStart } from './terminal-turn-stop-antigravity'
import { TerminalTurnStops, type TerminalTurnStopTarget } from './terminal-turn-stops'

/** The interrupted send: the Dispatch the sender named, and the mailbox routing stored the mail in. */
type TurnStopRoute = Parameters<TerminalInput['tryArmTerminalTurnStop']>[0]
type ArmedTurnStop = Parameters<TerminalInput['pressTerminalTurnStop']>[0]

/** Presses Stop on a worker's running turn so that it reads its interrupt mail, at most once a turn. */
export class TerminalTurnStopPresses {
  readonly stops: TerminalTurnStops

  constructor(
    private readonly deps: TerminalInputDeps,
    private readonly lifecycles: AgentPromptLifecycles
  ) {
    this.stops = new TerminalTurnStops({
      observeTurn: (target) => this.observeTurn(target),
      redeliver: (target) => deps.mail().redeliverAfterTurnStop(target),
      repoint: (mailbox) => deps.mail().mailPointerRepointScheduler.schedule(mailbox)
    })
  }

  /** Null when there is nothing to stop. The mail is stored either way, so a failed read costs only the Stop. */
  tryArm(route: TurnStopRoute): ArmedTurnStop | null {
    try {
      const target = this.resolveTarget(route)
      const turn = target && this.observeTurn(target)
      // Why isSpent first: a repeat within one turn ends here, before the SQL and screen reads.
      if (
        !target ||
        !turn ||
        this.stops.isSpent(target.ptyId, turn) ||
        !this.ownsMailbox(target) ||
        !this.mayPress(target, false)
      ) {
        return null
      }
      const lease = this.stops.arm(target, turn)
      return lease ? { route, target, lease } : null
    } catch {
      return null
    }
  }

  /** One write, never retried. Only a refused write proves that no byte left, so only it ends the hold
   *  early; anything failing before the write releases it. */
  async press({ route, target, lease }: ArmedTurnStop): Promise<void> {
    const { ptyHost, screens, agents, mail } = this.deps
    const agent = agents.getPaneTerminalAgent(target.ptyId)
    const key = agentTurnStopWrite(agent)
    // The agent itself must be in front: a shell, or a program the agent started, gets no Esc.
    let foreground: LaunchedAgentForeground =
      key && isTuiAgent(agent)
        ? await readExactAgentForeground(agents, ptyHost.ptyController, target.ptyId, agent)
        : 'unknown'
    if (
      foreground === 'agent' &&
      agent === 'antigravity' &&
      !screens.trustedScreens.read(target.ptyId)
    ) {
      await screens.trustedScreens.catchUp(target.ptyId)
      foreground = await readExactAgentForeground(
        agents,
        ptyHost.ptyController,
        target.ptyId,
        agent
      )
    }
    // Read again: the Dispatch, its mailbox or the turn may have moved meanwhile.
    const current = foreground === 'agent' ? this.resolveTarget(route) : null
    if (
      !key ||
      !current ||
      !isSameTurn(current, target) ||
      !lease.holds() ||
      !this.ownsMailbox(current) ||
      !this.mayPress(current, true)
    ) {
      lease.release(agent === 'antigravity')
      return
    }
    // A stopped turn drops the check its pointer queued.
    mail().orchestrationMailboxPointerDelivery.holds.forgetPty(target.ptyId)
    let settlement: WriteSettlement
    try {
      settlement = await writeOrchestrationPointerWithSettlement({
        ptyId: target.ptyId,
        data: key,
        controller: ptyHost.ptyController
      })
    } catch {
      return
    }
    if (settlement.outcome === 'refused') {
      lease.release()
    }
  }

  private resolveTarget({ addressed, mailbox }: TurnStopRoute): TerminalTurnStopTarget | null {
    const { orchestration, records, mail } = this.deps
    const dispatchId = addressed.startsWith('dispatch:') ? addressed.slice('dispatch:'.length) : ''
    const dispatch = dispatchId
      ? orchestration.openedDb?.dispatches.getDispatchContextById(dispatchId)
      : null
    const handle = dispatch?.assignee_handle
    const paneKey = dispatch?.assignee_pane_key
    const ptyId = handle ? records.getTerminalPtyIdForHandle(handle) : null
    if (
      dispatch?.status !== 'dispatched' ||
      !handle ||
      !paneKey ||
      !ptyId ||
      // Only a visible pane: proving its foreground agent then never needs a scan.
      records.getLeavesForPty(ptyId).length === 0 ||
      !this.canProveAgentInFront(ptyId)
    ) {
      return null
    }
    const submit = mail().resolveOrchestrationPointerSubmitTarget(ptyId)
    const hookStartedAt = this.hookTurnStart(
      { ptyId, handle, paneKey },
      records.ptysById.get(ptyId)?.lastAgentStatusWorkingStartedAtEpochMs ?? null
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
  private ownsMailbox(target: TerminalTurnStopTarget): boolean {
    const { mailboxTerminals, orchestrationMailboxOwner } = this.deps.mail()
    const terminal = mailboxTerminals.forPty(target.ptyId)
    return (
      !!terminal &&
      orchestrationMailboxOwner.resolve(terminal, undefined, { routeDirectMail: false }) ===
        target.mailbox
    )
  }

  /** Never on Windows, nor where a local owner would have to list every session to answer. */
  private canProveAgentInFront(ptyId: string): boolean {
    const { records, ptyHost, agents } = this.deps
    return (
      agents.launchedAgentHostProvesAgent(ptyId) &&
      (!!records.ptysById.get(ptyId)?.connectionId ||
        ptyHost.ptyController?.supportsForegroundObservation?.(ptyId) === true)
    )
  }

  /** From the main agent's fresh hook row: null if none for this turn, false if it is not working. */
  private hookTurnStart(
    target: Pick<TerminalTurnStopTarget, 'ptyId' | 'handle' | 'paneKey'>,
    turnStartedAt: number | null
  ) {
    return selectTurnStopHookStart({
      ...target,
      turnStartedAt,
      hookOnlyAntigravity: this.deps.mail().isHookOnlyAntigravity(target.ptyId),
      rawRows: this.deps.host.inputs.getPublicAgentStatusSnapshotForPane?.(target.paneKey) ?? []
    })
  }

  /** The running turn's identity from keyed facts alone, no screen or snapshot read; null when the
   *  agent is not working in it. A changed hook turn start is a turn replaced under a working title. */
  private observeTurn(target: TerminalTurnStopTarget): string | null {
    const pty = this.deps.records.ptysById.get(target.ptyId)
    if (!pty?.connected || !pty.incarnationId) {
      return null
    }
    const hookOnly =
      target.hookStartedAt !== null && this.deps.mail().isHookOnlyAntigravity(target.ptyId)
    const titleStartedAt =
      pty.lastAgentStatusObservedLive && pty.lastAgentStatus === 'working'
        ? (pty.lastAgentStatusWorkingStartedAtEpochMs ?? null)
        : null
    const turnStartedAt = hookOnly ? target.hookStartedAt : titleStartedAt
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
      this.deps.records.ptyGenerations.of(target.ptyId),
      this.lifecycles.get(target.ptyId)?.workingSequence ?? 0,
      turnStartedAt
    ].join('|')
  }

  /** Esc reaches only the turn itself: no input may be queued in it (a stopped turn hands queued
   *  input back to the composer as a draft), so the turn must have started at rest after the last
   *  input; a permission answered mid-turn restarts the working clock without ending the turn. */
  private mayPress(target: TerminalTurnStopTarget, requireCaughtUpScreen: boolean): boolean {
    const { records, agents, mail, workers } = this.deps
    const pty = records.ptysById.get(target.ptyId)
    const hookOnly = mail().isHookOnlyAntigravity(target.ptyId)
    const startedAt = hookOnly
      ? target.hookStartedAt
      : (pty?.lastAgentStatusWorkingStartedAtEpochMs ?? null)
    const lastInputAt = records.terminalRunFacts.readLastInputAt(target.ptyId)
    return (
      !!pty &&
      (hookOnly || !pty.lastAgentStatusEndedTurn) &&
      agentTurnStopWrite(agents.getPaneTerminalAgent(target.ptyId)) !== null &&
      startedAt !== null &&
      workers().workerStopInput.isEmpty(target.ptyId, startedAt, lastInputAt) &&
      !mail().refusesTurnStop(target.ptyId, requireCaughtUpScreen)
    )
  }
}

function isSameTurn(current: TerminalTurnStopTarget, armed: TerminalTurnStopTarget): boolean {
  return (
    current.ptyId === armed.ptyId &&
    current.processIncarnation === armed.processIncarnation &&
    // A hook turn that appeared or changed during the read may be a newer turn.
    current.hookStartedAt === armed.hookStartedAt
  )
}
