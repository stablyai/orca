import { OrcaRuntimeWithWindowOwnership } from '../../window-ownership/orca-runtime-window-ownership'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { isLiveObservation } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { isChatAgentSuspension } from '../../../../shared/native-chat/agent-presence/chat-agent-watchdog-policy'
import type { RuntimeTerminalAgentStatus } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
type Runtime = OrcaRuntimeWithWindowOwnership

/** Which local agent terminals hold a stopped (Ctrl+Z) agent, in chat view or terminal view alike: its session is
 *  still taken, so a Resume would run it twice and a client must not offer one. */
export abstract class OrcaRuntimeWithAgentSuspension extends OrcaRuntimeWithWindowOwnership {
  /** Each stopped agent's terminal, with the agent: a Ctrl+Z's finish mark retires the launch that named it. */
  private readonly suspendedAgents = new Map<string, TuiAgent>()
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
      this.suspendedAgents.set(ptyId, agent)
    }
  }

  protected override noteCommandStarted(ptyId: string): void {
    super.noteCommandStarted(ptyId)
    const agent = this.suspendedAgents.get(ptyId)
    if (!agent) {
      return
    }
    // `fg` starts a command too: once the agent is in front again its next finish is a real exit. Any other command
    // leaves it stopped, and its finish is never read as the agent's.
    void this.readLaunchedAgentForeground(ptyId, agent)
      .then((foreground) => {
        if (foreground === 'agent' && this.suspendedAgents.delete(ptyId)) {
          this.onSuspendedAgentResumed(ptyId)
        }
      })
      .catch(() => {
        // An unreadable foreground keeps the agent stopped; the next command start reads again.
      })
  }

  /** The stopped agent is in front again. */
  protected onSuspendedAgentResumed(_ptyId: string): void {}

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
