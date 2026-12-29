import { TERMINAL_HANDLE_STALE_ERROR } from '../identity/terminal-identity-probe'
import { LAUNCH_ACCOUNT_GRANT_ENV } from '#shared/agent-accounts/launch-account-pin'
import {
  claudePaneAccountEnv,
  paneOverridesClaudeAccount
} from '../../../claude-accounts/runtime-auth/pane-launch-account'
import {
  ensureClaudeAgentTeamsShimDir,
  resolveClaudeAgentTeamsShimBin
} from './claude-agent-teams-shim-env'
import type {
  AgentTeamsTerminalApi,
  AgentTeamsTmuxCompatRequest,
  AgentTeamsTmuxCompatResponse
} from '../agent-teams/claude-agent-teams-types'
import type { LivePtyHandle } from '../identity/terminal-handle-records'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import type { PtyLivenessVerdict } from '#shared/terminal/pty/lifecycle/pty-liveness-verdict'
import type { ClaudeAgentTeamsService } from '../agent-teams/claude-agent-teams-service'
import type { PrepareClaudeAuth } from '../../../pty/host-env/types'

type LeaderLaunch = { env: Record<string, string>; envToDelete: string[] }

export type ClaudeAgentTeamLeadsHost = {
  /** The commands a team's panes run on real terminals. */
  terminals: Omit<AgentTeamsTerminalApi, 'probeTerminalSource'>
  getHandleForPaneKey(paneKey: string): string | null
  getHandleRecord(handle: string): { ptyId: string | null } | undefined
  getLivePty(handle: string): LivePtyHandle | null
  getLiveLeaf(handle: string): { leaf: RuntimeLeafRecord }
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getLivenessVerdict(ptyId: string): PtyLivenessVerdict | null
}

/** Makes a terminal the leader of a Claude agent team, and runs its teammates' panes. */
export class ClaudeAgentTeamLeads {
  constructor(
    private readonly host: ClaudeAgentTeamLeadsHost,
    private readonly teams: ClaudeAgentTeamsService,
    private readonly prepareClaudeAuth: PrepareClaudeAuth | undefined
  ) {}

  async handleTmuxCompat(
    request: AgentTeamsTmuxCompatRequest,
    signal?: AbortSignal
  ): Promise<AgentTeamsTmuxCompatResponse> {
    return await this.teams.handleTmuxCompat(
      request,
      {
        ...this.host.terminals,
        probeTerminalSource: (handle) => this.probeTerminalSource(handle)
      },
      signal
    )
  }

  async prepareLeader(args: {
    paneKey: string
    admit?: (ptyId: string) => Promise<void>
    baseEnv?: Record<string, string>
    prepareAuth?: boolean
  }): Promise<LeaderLaunch> {
    const handle = this.host.getHandleForPaneKey(args.paneKey)
    if (!handle) {
      throw new Error('claude_agent_teams_requires_orca_terminal')
    }
    const livePtyId = () => {
      const id = this.host.getLivePty(handle)?.pty.ptyId ?? this.host.getLiveLeaf(handle).leaf.ptyId
      return id && this.host.getLivenessVerdict(id)?.status !== 'exited' ? id : null
    }
    const ptyId = livePtyId()
    if (!ptyId) {
      throw new Error(TERMINAL_HANDLE_STALE_ERROR)
    }
    const incarnation = this.host.getPty(ptyId)?.incarnationId
    await args.admit?.(ptyId)
    return await this.prepareLeaderForHandle({
      handle,
      checkLeader: () => {
        if (
          this.host.getHandleForPaneKey(args.paneKey) !== handle ||
          livePtyId() !== ptyId ||
          this.host.getPty(ptyId)?.incarnationId !== incarnation
        ) {
          throw new Error(TERMINAL_HANDLE_STALE_ERROR)
        }
      },
      baseEnv: args.baseEnv,
      prepareAuth: args.prepareAuth
    })
  }

  async prepareLeaderForHandle(args: {
    handle: string
    checkLeader?: () => void
    baseEnv?: Record<string, string>
    prepareAuth?: boolean
  }): Promise<LeaderLaunch> {
    const baseEnv = {
      ...process.env,
      ...args.baseEnv
    }
    const paneEnv = args.baseEnv ?? {}
    // A granted lead already runs on its grant's login, as a pinned `claude` skips the host's.
    const auth =
      args.prepareAuth &&
      this.prepareClaudeAuth &&
      !paneEnv[LAUNCH_ACCOUNT_GRANT_ENV] &&
      !paneOverridesClaudeAccount(paneEnv)
        ? await this.prepareClaudeAuth()
        : null
    const account = auth ? claudePaneAccountEnv(paneEnv, auth) : { env: {}, envToDelete: [] }
    const shimDir = await ensureClaudeAgentTeamsShimDir()
    const shimBin = resolveClaudeAgentTeamsShimBin(baseEnv)
    args.checkLeader?.()
    const launch = this.teams.createLaunchEnv({
      leaderHandle: args.handle,
      baseEnv,
      shimDir,
      shimBin
    })
    return { env: { ...account.env, ...launch.env }, envToDelete: account.envToDelete }
  }

  shareLeadMcpEnv(leadEnv: Readonly<Record<string, string>>): void {
    this.teams.shareLeadMcpRelayEnv(leadEnv)
  }

  // Why: a leader handle that never binds to a PTY (lost pane race) has no exit
  // or close path to evict its team, so the abandoning caller must release it.
  releaseLeader(handle: string): void {
    this.teams.removeTeamForLeaderHandle(handle)
  }

  private probeTerminalSource(
    handle: string
  ): ReturnType<NonNullable<AgentTeamsTerminalApi['probeTerminalSource']>> {
    const livePty = this.host.getLivePty(handle)
    if (livePty) {
      if (livePty.pty.connected) {
        return 'live'
      }
      return this.host.getLivenessVerdict(livePty.pty.ptyId)?.status === 'exited'
        ? 'exited'
        : 'unavailable'
    }
    const retainedPtyId = this.host.getHandleRecord(handle)?.ptyId
    if (retainedPtyId && this.host.getLivenessVerdict(retainedPtyId)?.status === 'exited') {
      return 'exited'
    }
    try {
      this.host.getLiveLeaf(handle)
      return 'live'
    } catch (error) {
      return error instanceof Error && error.message === TERMINAL_HANDLE_STALE_ERROR
        ? 'unavailable'
        : 'live'
    }
  }
}
