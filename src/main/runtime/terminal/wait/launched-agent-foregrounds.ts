import {
  describeLaunchedAgentHost,
  readLaunchedAgentForeground,
  readExactAgentForeground,
  readAdoptedRootAgentForeground,
  type LaunchedAgentHost,
  type ExactAgentName
} from './launched-agent-foreground'
import type { LaunchedAgentForeground } from './launched-agent-foreground-verdict'
import { ptyPathFlavor } from '../output/terminal-cwd-tracker'
import { reattachedRestTitleAgent } from './reattached-rest-title'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type { ReattachedAgentStatus } from '../output/reattached-agent-status'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'

export type LaunchedAgentForegroundsHost = {
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getPtyController(): RuntimePtyController | null
  getOutputSequence(ptyId: string): number
  getLifecycleGeneration(ptyId: string): number
}

/** The host a terminal's launched agent runs on, and what that host can prove about it. */
export function launchedAgentHostOf(pty: RuntimePtyWorktreeRecord | undefined): LaunchedAgentHost {
  return describeLaunchedAgentHost(pty, () => ptyPathFlavor(pty))
}

/** Whether the agent a terminal launched is the program in front of it now. */
export class LaunchedAgentForegrounds {
  constructor(
    private readonly host: LaunchedAgentForegroundsHost,
    private readonly reattachedStatus: ReattachedAgentStatus
  ) {}

  /** Read at the physical owner; discard a result that outlived this runtime binding. */
  async readLaunchedAgentForeground(
    ptyId: string,
    agent: TuiAgent | null,
    exact?: ExactAgentName
  ): Promise<LaunchedAgentForeground> {
    const pty = this.host.getPty(ptyId)
    const incarnation = pty?.incarnationId
    const host = launchedAgentHostOf(pty)
    const result = await readLaunchedAgentForeground(
      this.host.getPtyController(),
      host,
      ptyId,
      agent,
      incarnation ?? undefined,
      exact
    )
    return this.host.getPty(ptyId) === pty && pty?.incarnationId === incarnation
      ? result
      : 'unknown'
  }

  /** Whether a command mark's agent is itself still in front: any other program is the shell's turn. */
  readCommandMarkForeground(ptyId: string, agent: TuiAgent): Promise<LaunchedAgentForeground> {
    return readExactAgentForeground(this, this.host.getPtyController(), ptyId, agent)
  }

  /** The rest title's own agent is in front of a pane unchanged since the read began: its idle counts
   *  for the process now running. */
  async confirmRestTitle(ptyId: string, agent: TuiAgent): Promise<boolean> {
    // Why first: a host that can't find an agent in front (Windows, WSL) can never confirm one.
    if (!this.hostProvesAgent(ptyId)) {
      return false
    }
    const pty = this.host.getPty(ptyId)
    const incarnationId = pty?.incarnationId
    const outputClockAt = this.reattachedStatus.readOutputClockAt(ptyId)
    const sequence = this.host.getOutputSequence(ptyId)
    const generation = this.host.getLifecycleGeneration(ptyId)
    const foreground = await this.readRestTitleForeground(pty, ptyId, agent)
    if (
      foreground !== 'agent' ||
      !pty ||
      this.host.getPty(ptyId) !== pty ||
      // Why: an in-place rebind keeps the record, generation and clock but runs another process.
      pty.incarnationId !== incarnationId ||
      this.host.getLifecycleGeneration(ptyId) !== generation ||
      this.reattachedStatus.readOutputClockAt(ptyId) !== outputClockAt ||
      this.host.getOutputSequence(ptyId) !== sequence ||
      reattachedRestTitleAgent(pty) !== agent
    ) {
      return false
    }
    this.reattachedStatus.apply(ptyId, 'idle')
    return true
  }

  /** Whether the pane's execution host can find a launched agent in front: a Windows one cannot. */
  hostProvesAgent(ptyId: string): boolean {
    return !launchedAgentHostOf(this.host.getPty(ptyId)).windows
  }

  hostProvesShellAlone(ptyId: string): boolean {
    return launchedAgentHostOf(this.host.getPty(ptyId)).shellAloneProvable
  }

  private readRestTitleForeground(
    pty: RuntimePtyWorktreeRecord | undefined,
    ptyId: string,
    agent: TuiAgent
  ): Promise<LaunchedAgentForeground> {
    if (
      !pty ||
      pty.connectionId ||
      this.host.getPtyController()?.supportsForegroundObservation?.(ptyId)
    ) {
      return readExactAgentForeground(this, this.host.getPtyController(), ptyId, agent)
    }
    // Why the root on an old local owner: its launched-agent read lists every session per pane.
    // Attach can come before discovery stores it; the rest-title gate reads again once it does.
    const root = pty.adoptedRootProcess
    if (!root || root.incarnationId !== pty.incarnationId) {
      return Promise.resolve('unknown')
    }
    return readAdoptedRootAgentForeground(this.host.getPtyController(), root.pid, ptyId, agent)
  }
}
