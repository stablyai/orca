import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { PtyIncarnationId } from '#shared/terminal/pty/lifecycle/pty-incarnation'
import type { DaemonLaunchNotes } from './daemon-launch-note'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { TerminalIdentitySource } from '../identity/terminal-identity-source'
import type { SleepingAgentLaunchConfig } from '#shared/agent-session/lifecycle/agent-session-resume'
import { isLaunchGone, recordFreshLaunch, retireLaunch } from '../launch/launch-evidence'
import type { DaemonLaunchNote } from '../../../daemon/protocol/daemon-launch-note-protocol'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'

/** The pane a spawn or reattach binds its PTY to, and what is known of the agent it starts. */
export type PtyRegistrationBinding = {
  tabId: string
  leafId: string
  incarnationId?: PtyIncarnationId
  /** Handle allocated for the replacement incarnation, when one is known. */
  terminalHandle?: string
  agentLaunchAuthority?: {
    launchToken: string
    launchAgent: TuiAgent
    launchConfig?: SleepingAgentLaunchConfig
  }
  /** The agent a fresh spawn's launch command starts, whose submits wait for its composer. */
  launchedAgent?: TuiAgent
  launchHasMoreSteps?: true
  providerReattachLaunchIdentity?: {
    incarnationId: PtyIncarnationId
    launchAgent: TuiAgent
  }
  /** A newly started process, which runs no launch but an admitted one. */
  freshSpawn?: true
  /** A reattach, with its host's launch note; none when the host keeps no notes (an older daemon, SSH). */
  reattach?: { launchNote?: DaemonLaunchNote | null }
}

export type RegisteredLaunchesHost = {
  paneOf(pty: RuntimePtyWorktreeRecord): { paneKey: string | null }
  watchLaunchComposer(ptyId: string, agent: TuiAgent | null): void
}

/** Records on a registered PTY which agent launch it runs, from the proof its spawn or reattach carries. */
export class RegisteredLaunches {
  constructor(
    private readonly identity: TerminalIdentitySource,
    private readonly host: RegisteredLaunchesHost,
    private readonly daemonNotes: DaemonLaunchNotes
  ) {}

  record(
    pty: RuntimePtyWorktreeRecord,
    paneKey: string | null,
    binding: PtyRegistrationBinding | undefined
  ): void {
    const agentLaunchAuthority = binding?.agentLaunchAuthority
    if (
      agentLaunchAuthority &&
      paneKey &&
      binding.incarnationId &&
      pty.incarnationId === binding.incarnationId &&
      this.host.paneOf(pty).paneKey === paneKey &&
      pty.launchToken === null &&
      agentLaunchAuthority.launchToken.length > 0 &&
      agentLaunchAuthority.launchToken.length <= 128 &&
      isTuiAgent(agentLaunchAuthority.launchAgent)
    ) {
      const { launchToken, launchAgent, launchConfig } = agentLaunchAuthority
      this.identity.setPtyLaunchIdentity(pty, launchToken, binding.incarnationId)
      pty.launchAgent = launchAgent
      pty.foregroundAgent = null
      recordFreshLaunch(pty, { agent: launchAgent, token: launchToken, config: launchConfig })
      if (binding.freshSpawn) {
        // Window starts arm the daemon note here; main starts send theirs when recording the launch.
        this.daemonNotes.arm(pty)
      }
    } else if (binding?.freshSpawn && pty.incarnationId === (binding.incarnationId ?? null)) {
      retireLaunch(pty)
      pty.launchAgent = null
      pty.launchCommandAgent = binding.launchedAgent ?? null
      pty.foregroundAgent = null
    }
    if (binding?.freshSpawn) {
      pty.launchHasMoreSteps = binding.launchHasMoreSteps
    }
    this.host.watchLaunchComposer(pty.ptyId, binding?.launchedAgent ?? null)
    const providerReattachLaunchIdentity = binding?.providerReattachLaunchIdentity
    let reattachedAgent: TuiAgent | undefined
    if (
      providerReattachLaunchIdentity &&
      // The daemon names its session's first agent for life, even after that agent quit.
      !isLaunchGone(pty) &&
      paneKey &&
      binding.incarnationId === providerReattachLaunchIdentity.incarnationId &&
      pty.incarnationId === providerReattachLaunchIdentity.incarnationId &&
      this.host.paneOf(pty).paneKey === paneKey &&
      isTuiAgent(providerReattachLaunchIdentity.launchAgent)
    ) {
      // Why: daemon metadata owns the surviving process; its incarnation fence restores identity without minting renderer launch authority.
      pty.launchAgent = reattachedAgent = providerReattachLaunchIdentity.launchAgent
    }
    // An older relay reports no incarnation; that still can't prove the launch gone.
    if (binding?.reattach && (pty.incarnationId ?? undefined) === binding.incarnationId) {
      const { launchNote } = binding.reattach
      this.daemonNotes.recordReattached(pty, binding.incarnationId, launchNote, reattachedAgent)
    }
  }
}
