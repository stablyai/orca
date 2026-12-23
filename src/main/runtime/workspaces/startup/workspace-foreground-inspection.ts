import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { OrcaRuntimeWithListManagedWorktrees } from '../managed-workspace-operations'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { resolveTerminalTitlePolicyAgentType } from '../../../../shared/agent-status/title/terminal-title-agent-type'
import type { ForegroundShellProbe } from '../../orchestration/mailbox/routing/mailbox-delivery-target'
import {
  describeLaunchedAgentHost,
  readAdoptedRootAgentForeground,
  readExactAgentForeground,
  readLaunchedAgentForeground,
  type ExactAgentName,
  type LaunchedAgentForeground,
  type LaunchedAgentHost
} from '../../terminal/wait/launched-agent-foreground'
import { reattachedRestTitleAgent } from '../../terminal/wait/reattached-rest-title'

export abstract class OrcaRuntimeWithForegroundInspection extends OrcaRuntimeWithListManagedWorktrees {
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

  /** Mail waits while a shell is in front: the pane's agent status outlives the agent's exit.
   *  A local daemon without per-terminal foreground observation would list every session per read. */
  protected mailForegroundShellProbe(ptyId: string): ForegroundShellProbe | null {
    const pty = this.ptysById.get(ptyId)
    const agent =
      this.getPaneTerminalAgent(ptyId) ??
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
      read: async () => (await this.readLaunchedAgentForeground(ptyId, tuiAgent)) === 'shell'
    }
  }

  /** Whether a command mark's agent is itself still in front: any other program is the shell's turn. */
  readCommandMarkForeground(
    ptyId: string,
    agent: TuiAgent,
    exact?: ExactAgentName
  ): Promise<LaunchedAgentForeground> {
    return readExactAgentForeground(this, this.ptyController, ptyId, agent, exact)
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
    return describeLaunchedAgentHost(pty, () => this.pathFlavorForPty(pty))
  }
}
