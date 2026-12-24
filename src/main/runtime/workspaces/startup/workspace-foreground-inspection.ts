import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { OrcaRuntimeWithListManagedWorktrees } from '../managed-workspace-operations'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { resolveTerminalTitlePolicyAgentType } from '../../../../shared/agent-status/title/terminal-title-agent-type'
import {
  isSameAgentProcess,
  type AgentProcessIdentity
} from '../../../../shared/agent-status/process/agent-process-presence'
import type { ForegroundShellProbe } from '../../orchestration/mailbox/routing/mailbox-delivery-target'
import type { DeferredReservedTypesByMailbox } from '../../orchestration/mailbox/terminal-pointer/mailbox-pointer-state'
import {
  describeLaunchedAgentHost,
  readAdoptedRootAgentForeground,
  readExactAgentForeground,
  readLaunchedAgentForeground,
  readNamedAgentForeground,
  readLocalPtyRootPid,
  type ExactAgentName,
  type LaunchedAgentForeground,
  type LaunchedAgentHost
} from '../../terminal/wait/launched-agent-foreground'
import { isScreenIdleRefused } from '../../terminal/wait/statusless-agent-mail-readiness'
import {
  readPaneFrontEvidence,
  type PaneFrontEvidence
} from '../../terminal/wait/pane-front-evidence'
import { rankTerminalDeliveryRefusal } from '../../terminal/wait/terminal-delivery-refusal'
import { reattachedRestTitleAgent } from '../../terminal/wait/reattached-rest-title'

type PaneHookOwner = {
  paneKey: string
  agent: TuiAgent
  process: AgentProcessIdentity
  reportedAt: number
}
type UnprovenMailHookOwner = { owner: PaneHookOwner; detached: boolean; outputSequence: number }
import { ptyPathFlavor } from '../../terminal/output/terminal-cwd-tracker'

export abstract class OrcaRuntimeWithForegroundInspection extends OrcaRuntimeWithListManagedWorktrees {
  protected abstract armDeliveryRecheck(
    ptyId: string,
    reserved?: DeferredReservedTypesByMailbox
  ): void
  /** Terminals whose hook-named agent the last mail probe could not prove in front. */
  protected readonly unprovenMailHookOwners = new WeakMap<
    RuntimePtyWorktreeRecord,
    UnprovenMailHookOwner
  >()

  launchedAgentTerminalIdentity(ptyId: string): unknown {
    return this.ptysById.get(ptyId)
  }

  /** Read at the physical owner; discard a result that outlived this runtime binding. */
  async readLaunchedAgentForeground(
    ptyId: string,
    agent: TuiAgent | null,
    exact?: ExactAgentName
  ): Promise<LaunchedAgentForeground> {
    const pty = this.ptysById.get(ptyId)
    const incarnation = pty?.incarnationId
    const host = this.launchedAgentHost(ptyId)
    const result = await readLaunchedAgentForeground(
      this.ptyController,
      host,
      ptyId,
      agent,
      incarnation ?? undefined,
      exact
    )
    return this.ptysById.get(ptyId) === pty && pty?.incarnationId === incarnation
      ? result
      : 'unknown'
  }

  /** The agent mail's guards apply to: the pane's own, else the one its hooks name. A wrapper such as
   *  sudo runs the agent on a pty of its own, so the pane's foreground never names it (#47058). */
  protected getMailRecipientAgent(ptyId: string): TerminalAgent | null {
    return this.getPaneTerminalAgent(ptyId) ?? this.readHookOwner(ptyId)?.agent ?? null
  }

  /** The hooks' agent, only where mail would be held without it. */
  protected readMailHookOwner(ptyId: string): PaneHookOwner | null {
    const pty = this.ptysById.get(ptyId)
    const owner = pty && !this.getPaneTerminalAgent(ptyId) ? this.readHookOwner(ptyId) : null
    return pty && owner && rankTerminalDeliveryRefusal(this.tuiIdleEvidenceSource, pty, false)
      ? owner
      : null
  }

  /** The last probe's refusal still stands: a program that comes to the front paints, an agent that
   *  changes reports, and a detached process never returns. */
  protected isMailHookOwnerStillUnproven(ptyId: string): boolean {
    const pty = this.ptysById.get(ptyId)
    const unproven = pty && this.unprovenMailHookOwners.get(pty)
    const owner = unproven ? this.readHookOwner(ptyId) : null
    return (
      !!unproven &&
      !!owner &&
      isSameAgentProcess(owner.process, unproven.owner.process) &&
      (unproven.detached ||
        (owner.reportedAt === unproven.owner.reportedAt &&
          this.getPtyOutputSequence(ptyId) === unproven.outputSequence))
    )
  }

  private async readMailHookOwnerFront(
    ptyId: string,
    incarnationId: string | undefined,
    owner: PaneHookOwner
  ): Promise<PaneFrontEvidence> {
    // The presence check first: it settles an exit or a stop on the row.
    if ((await this.checkHookAgentPresenceFn?.(owner.paneKey)) !== 'live') {
      return 'unproven'
    }
    const rootPid = await readLocalPtyRootPid(this.ptyController, ptyId, incarnationId).catch(
      () => undefined
    )
    return rootPid ? readPaneFrontEvidence(rootPid, owner.process.pid) : 'unproven'
  }

  private readHookOwner(ptyId: string): PaneHookOwner | null {
    const incarnationId = this.ptysById.get(ptyId)?.incarnationId
    // Why: the hook row outlives its agent, so it counts only where the host can prove who is in front.
    if (
      !incarnationId ||
      this.launchedAgentHost(ptyId).windows ||
      !this.ptyController?.supportsForegroundObservation?.(ptyId)
    ) {
      return null
    }
    for (const paneKey of this.collectPaneKeysForPty(ptyId)) {
      const observed = this.readObservedAgentStatusPaneIdentityFn(paneKey)
      if (
        observed.kind !== 'observed' ||
        observed.processIncarnation !== `${ptyId}:${incarnationId}`
      ) {
        continue
      }
      const identity = this.readPaneAgentIdentity(paneKey, null)
      if (identity?.sessionOwner && isTuiAgent(identity.status.agentType)) {
        const { agentType: agent, receivedAt: reportedAt } = identity.status
        return { paneKey, agent, process: identity.sessionOwner, reportedAt }
      }
    }
    return null
  }

  /** Mail waits while a shell is in front: the pane's agent status outlives the agent's exit.
   *  A local daemon without per-terminal foreground observation would list every session per read. */
  protected mailForegroundShellProbe(ptyId: string): ForegroundShellProbe | null {
    const pty = this.ptysById.get(ptyId)
    if (pty?.screenIdleAgent) {
      return this.screenIdleForegroundProbe(pty)
    }
    const hookOwner = this.readMailHookOwner(ptyId)
    const agent =
      this.getPaneTerminalAgent(ptyId) ??
      hookOwner?.agent ??
      (pty?.lastOscTitle ? resolveTerminalTitlePolicyAgentType(pty.lastOscTitle) : null)
    const host = this.launchedAgentHost(ptyId)
    // Windows proves only a local non-WSL shell alone; wsl.exe and SSH reads never see the agent.
    const unprovable = host.windows
      ? !host.shellAloneProvable
      : !host.remote && !this.ptyController?.supportsForegroundObservation?.(ptyId)
    if ((!isTuiAgent(agent) && (agent !== null || !pty?.lastExplicitAgentStatus)) || unprovable) {
      return null
    }
    const tuiAgent = isTuiAgent(agent) ? agent : null
    return {
      incarnationId: this.ptysById.get(ptyId)?.incarnationId ?? null,
      read: async () => {
        const outputSequence = this.getPtyOutputSequence(ptyId)
        const shell = (await this.readLaunchedAgentForeground(ptyId, tuiAgent)) === 'shell'
        if (!pty || !hookOwner) {
          return shell
        }
        const front = shell
          ? 'unproven'
          : await this.readMailHookOwnerFront(ptyId, pty.incarnationId ?? undefined, hookOwner)
        if (front === 'in-front') {
          this.unprovenMailHookOwners.delete(pty)
          return false
        }
        this.unprovenMailHookOwners.set(pty, {
          owner: hookOwner,
          detached: front === 'detached',
          outputSequence
        })
        return true
      },
      ...(hookOwner ? { onHeld: (reserved) => this.armDeliveryRecheck(ptyId, reserved) } : {})
    }
  }

  /** A send may start the probe that then holds its mail; `readTerminalMailHold` knows that hold only after this. */
  async waitForMailHoldVerdict(mailbox: string): Promise<void> {
    const terminal = this.orchestrationMailboxDeliveryTarget.resolveTerminal(mailbox)
    if (terminal) {
      await this.orchestrationMailboxDeliveryTarget.waitForHoldVerdict(terminal.ptyId)
    }
  }

  /** Only the agent's own fresh name lets mail into a pane idle by its ready screen alone: a shell
   *  without command marks shows that screen after the agent exits. */
  private screenIdleForegroundProbe(pty: RuntimePtyWorktreeRecord): ForegroundShellProbe {
    const { ptyId } = pty
    return {
      incarnationId: pty.incarnationId,
      read: async () => {
        const named = (await this.readScreenIdleForeground(pty)) === 'agent'
        pty.screenIdleRefusals = named ? 0 : (pty.screenIdleRefusals ?? 0) + 1
        return !named
      },
      onHeld: (mailboxes) => {
        this.screenIdle.withdraw(ptyId)
        if (!isScreenIdleRefused(pty)) {
          this.armDeliveryRecheck(ptyId, mailboxes)
        }
      }
    }
  }

  /** Read again before a typed notice's Enter; `agent` when the pane's idle is a report, not a screen. */
  protected async confirmForegroundBeforeEnter(ptyId: string): Promise<LaunchedAgentForeground> {
    const pty = this.ptysById.get(ptyId)
    if (!pty?.screenIdleAgent) {
      return 'agent'
    }
    const foreground = await this.readScreenIdleForeground(pty)
    if (foreground === 'shell') {
      this.screenIdle.withdraw(ptyId)
    }
    return foreground
  }

  protected override async assertForegroundBeforeEnter(ptyId: string): Promise<void> {
    if ((await this.confirmForegroundBeforeEnter(ptyId)) !== 'agent') {
      throw new Error('terminal_not_writable')
    }
  }

  private async readScreenIdleForeground(
    pty: RuntimePtyWorktreeRecord
  ): Promise<LaunchedAgentForeground> {
    const { ptyId, incarnationId, screenIdleAgent } = pty
    if (!screenIdleAgent) {
      return 'unknown'
    }
    // An SSH owner fences its evidence but serves no fresh-name read.
    const foreground = await (pty.connectionId
      ? this.readLaunchedAgentForeground(ptyId, screenIdleAgent)
      : readNamedAgentForeground(this.ptyController, ptyId, screenIdleAgent))
    if (this.ptysById.get(ptyId) !== pty || pty.incarnationId !== incarnationId) {
      return 'unknown'
    }
    pty.screenIdleUnnamed = foreground !== 'agent'
    return foreground
  }

  /** Whether a command mark's agent is itself still in front: any other program is the shell's turn. */
  readCommandMarkForeground(ptyId: string, agent: TuiAgent): Promise<LaunchedAgentForeground> {
    return readExactAgentForeground(this, this.ptyController, ptyId, agent)
  }

  /** The rest title's own agent is in front of a pane unchanged since the read began: its idle counts
   *  for the process now running. */
  protected async confirmReattachedRestTitle(ptyId: string, agent: TuiAgent): Promise<boolean> {
    // Why first: a host that can't find an agent in front (Windows, WSL) can never confirm one.
    if (!this.launchedAgentHostProvesAgent(ptyId)) {
      return false
    }
    const pty = this.ptysById.get(ptyId)
    const incarnationId = pty?.incarnationId
    const outputClockAt = this.readOutputClockAt(ptyId)
    const sequence = this.getPtyOutputSequence(ptyId)
    const generation = this.getPtyLifecycleGeneration(ptyId)
    const foreground = await this.readRestTitleForeground(pty, ptyId, agent)
    if (
      foreground !== 'agent' ||
      !pty ||
      this.ptysById.get(ptyId) !== pty ||
      // Why: an in-place rebind keeps the record, generation and clock but runs another process.
      pty.incarnationId !== incarnationId ||
      this.getPtyLifecycleGeneration(ptyId) !== generation ||
      this.readOutputClockAt(ptyId) !== outputClockAt ||
      this.getPtyOutputSequence(ptyId) !== sequence ||
      reattachedRestTitleAgent(pty) !== agent
    ) {
      return false
    }
    this.applyReattachedAgentStatus(ptyId, 'idle')
    return true
  }

  private readRestTitleForeground(
    pty: RuntimePtyWorktreeRecord | undefined,
    ptyId: string,
    agent: TuiAgent
  ): Promise<LaunchedAgentForeground> {
    if (!pty || pty.connectionId || this.ptyController?.supportsForegroundObservation?.(ptyId)) {
      return readExactAgentForeground(this, this.ptyController, ptyId, agent)
    }
    // Why the root on an old local owner: its launched-agent read lists every session per pane.
    // Attach can come before discovery stores it; the rest-title gate reads again once it does.
    const root = pty.adoptedRootProcess
    if (!root || root.incarnationId !== pty.incarnationId) {
      return Promise.resolve('unknown')
    }
    return readAdoptedRootAgentForeground(this.ptyController, root.pid, ptyId, agent)
  }

  /** Whether the pane's execution host can find a launched agent in front: a Windows one cannot. */
  launchedAgentHostProvesAgent(ptyId: string): boolean {
    return !this.launchedAgentHost(ptyId).windows
  }

  launchedAgentHostProvesShellAlone(ptyId: string): boolean {
    return this.launchedAgentHost(ptyId).shellAloneProvable
  }

  private launchedAgentHost(ptyId: string): LaunchedAgentHost {
    const pty = this.ptysById.get(ptyId)
    return describeLaunchedAgentHost(pty, () => ptyPathFlavor(pty))
  }
}
