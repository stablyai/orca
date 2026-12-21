import { OrcaRuntimeWithWindowOwnership } from '../../window-ownership/orca-runtime-window-ownership'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { isLiveObservation } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { isChatAgentSuspension } from '../../../../shared/native-chat/agent-presence/chat-agent-watchdog-policy'
import type { RuntimeTerminalAgentStatus } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  readExactAgentForeground,
  type LaunchedAgentForeground
} from '../../terminal/wait/launched-agent-foreground'
type Runtime = OrcaRuntimeWithWindowOwnership

/** `fg`'s start mark comes before the job takes the terminal, so a read that misses it looks once more. */
const FG_REREAD_MS = 1_000

/** `commandSince`: a command started after the stop, so an exit proven now is no longer the stop's own mark. */
type StoppedAgent = { agent: TuiAgent; commandSince: boolean }

/** Which local agent terminals hold a stopped (Ctrl+Z) agent, in chat view or terminal view alike: its session is
 *  still taken, so a Resume would run it twice and a client must not offer one. */
export abstract class OrcaRuntimeWithAgentSuspension extends OrcaRuntimeWithWindowOwnership {
  /** Each stopped agent's terminal, with the agent: a Ctrl+Z's finish mark retires the launch that named it. */
  private readonly suspendedAgents = new Map<string, StoppedAgent>()
  /** The agent a finish mark found, read before the mark retires its launch. */
  private readonly agentAtFinish = new Map<string, TuiAgent | null>()

  protected override retirePtyAgentLaunchAuthority(ptyId: string, confirmedExit?: boolean): void {
    if (confirmedExit) {
      this.agentAtFinish.set(ptyId, this.agentOfPty(ptyId))
    }
    super.retirePtyAgentLaunchAuthority(ptyId, confirmedExit)
  }

  protected override onShellCommandFinished(ptyId: string, exitCode: number | null): void {
    const agent = this.agentAtFinish.get(ptyId) ?? this.agentOfPty(ptyId)
    this.agentAtFinish.delete(ptyId)
    super.onShellCommandFinished(ptyId, exitCode)
    if (agent && isChatAgentSuspension(exitCode)) {
      this.suspendedAgents.set(ptyId, { agent, commandSince: false })
    }
  }

  protected override noteCommandStarted(ptyId: string): void {
    super.noteCommandStarted(ptyId)
    const stopped = this.suspendedAgents.get(ptyId)
    if (!stopped) {
      return
    }
    stopped.commandSince = true
    // `fg` starts a command too: once the agent itself is in front its next finish is a real exit. Another program
    // (vim) leaves it stopped, and its finish is never read as the agent's.
    void this.clearIfAgentInFront(ptyId, stopped).then((cleared) => {
      if (!cleared) {
        setTimeout(() => void this.clearIfAgentInFront(ptyId, stopped), FG_REREAD_MS).unref?.()
      }
    })
  }

  /** The hook server proved the pane's agent gone: its process, probed again at a later mark (`kill %1`), or the
   *  shell alone. Where no host can prove it (SSH, WSL) the stop's own mark stands as an exit, so only a command
   *  started since then lets the proof end the stop. */
  override observeWorkerAgentExit(paneKey: string): void {
    super.observeWorkerAgentExit(paneKey)
    const handle = this.getTerminalHandleForPaneKey(paneKey)
    const ptyId = handle ? this.resolveLeafForHandle(handle)?.ptyId : undefined
    if (ptyId && this.suspendedAgents.get(ptyId)?.commandSince) {
      this.suspendedAgents.delete(ptyId)
      this.onSuspendedAgentExited(ptyId)
    }
  }

  /** While its agent is stopped only the agent itself in front counts: a program run meanwhile is not it. Windows
   *  and an agent whose process name is its interpreter (node) never name it, so they stay stopped until an exit. */
  protected readAgentForeground(
    ptyId: string,
    agent: TuiAgent,
    stopped: boolean
  ): Promise<LaunchedAgentForeground> {
    return stopped
      ? readExactAgentForeground(this, this.ptyController, ptyId, agent)
      : this.readLaunchedAgentForeground(ptyId, agent)
  }

  private async clearIfAgentInFront(ptyId: string, stopped: StoppedAgent): Promise<boolean> {
    if (this.suspendedAgents.get(ptyId) !== stopped) {
      return true
    }
    const foreground = await this.readAgentForeground(ptyId, stopped.agent, true).catch(
      () => 'unknown' as const
    )
    if (foreground !== 'agent' || this.suspendedAgents.get(ptyId) !== stopped) {
      return this.suspendedAgents.get(ptyId) !== stopped
    }
    this.suspendedAgents.delete(ptyId)
    this.onSuspendedAgentResumed(ptyId)
    return true
  }

  /** The stopped agent is in front again. */
  protected onSuspendedAgentResumed(_ptyId: string): void {}

  /** The stopped agent ended without coming back to the front. */
  protected onSuspendedAgentExited(_ptyId: string): void {}

  protected override isPaneAgentSuspended(ptyId: string): boolean {
    return this.suspendedAgents.has(ptyId)
  }

  override async getTerminalAgentStatus(handle: string): Promise<RuntimeTerminalAgentStatus> {
    const status = await super.getTerminalAgentStatus(handle)
    const ptyId = this.resolveLiveLeafForHandle(handle)?.ptyId
    return ptyId && this.suspendedAgents.has(ptyId) ? { ...status, suspended: true } : status
  }

  override onPtyExit(...args: Parameters<Runtime['onPtyExit']>): ReturnType<Runtime['onPtyExit']> {
    this.suspendedAgents.delete(args[0])
    this.agentAtFinish.delete(args[0])
    return super.onPtyExit(...args)
  }

  /** The agent Orca launched in this local terminal, or the one a live status row names: an exited agent's
   *  resume-only row must not make a later command's Ctrl+Z look like the agent's. */
  private agentOfPty(ptyId: string): TuiAgent | null {
    const pty = isRemoteRuntimePtyId(ptyId) ? undefined : this.ptysById.get(ptyId)
    if (!pty) {
      return null
    }
    if (pty.launchAgent) {
      return pty.launchAgent
    }
    const paneKey = this.paneOfPty(pty).paneKey
    const row = paneKey
      ? this.getAgentStatusRowsForPane(paneKey).find(
          (candidate) => isTuiAgent(candidate.agentType) && isLiveObservation(candidate)
        )
      : undefined
    return row && isTuiAgent(row.agentType) ? row.agentType : null
  }
}
