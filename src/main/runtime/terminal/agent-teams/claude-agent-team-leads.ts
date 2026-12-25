import type { ClaudeAgentTeamsService } from './claude-agent-teams-service'
import type {
  AgentTeamsTerminalApi,
  AgentTeamsTmuxCompatRequest,
  AgentTeamsTmuxCompatResponse,
  TerminalSourceState
} from './claude-agent-teams-types'
import {
  ensureClaudeAgentTeamsShimDir,
  resolveClaudeAgentTeamsShimBin
} from '../launch/claude-agent-teams-shim-env'
import { applyClaudeLaunchPreparation } from '../../../claude-accounts/runtime-auth/environment'
import { TERMINAL_HANDLE_STALE_ERROR } from '../identity/terminal-identity-probe'
import type { TerminalHandleRecord } from '../identity/terminal-handle-records'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import type { PtyLivenessVerdict } from '#shared/terminal/pty/lifecycle/pty-liveness-verdict'
import type { PrepareClaudeAuth } from '../../../ipc/pty/host-env/types'

type ClaudeAgentTeamLeadsHost = {
  getHandleForPaneKey(paneKey: string): string | null
  getHandleRecord(handle: string): TerminalHandleRecord | undefined
  getLivePty(handle: string): { pty: RuntimePtyWorktreeRecord } | null
  /** Throws when the handle names no pane in the window's graph. */
  getLiveLeaf(handle: string): { leaf: RuntimeLeafRecord }
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getLivenessVerdict(ptyId: string): PtyLivenessVerdict | null
  getPrepareAuth(): PrepareClaudeAuth | undefined
}

/** Starts terminals as Claude agent team leads and answers the tmux commands their teams run. */
export class ClaudeAgentTeamLeads {
  constructor(
    private readonly teams: ClaudeAgentTeamsService,
    private readonly host: ClaudeAgentTeamLeadsHost,
    private readonly terminals: Omit<AgentTeamsTerminalApi, 'probeTerminalSource'>
  ) {}

  handleTmuxCompat(
    request: AgentTeamsTmuxCompatRequest,
    signal?: AbortSignal
  ): Promise<AgentTeamsTmuxCompatResponse> {
    return this.teams.handleTmuxCompat(
      request,
      {
        ...this.terminals,
        probeTerminalSource: (handle) => this.probeTerminalSource(handle)
      },
      signal
    )
  }

  private probeTerminalSource(handle: string): TerminalSourceState {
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

  async prepareForPane(args: {
    paneKey: string
    admit?: (ptyId: string) => Promise<void>
    baseEnv?: Record<string, string>
    prepareAuth?: boolean
  }): Promise<{ env: Record<string, string>; envToDelete: string[] }> {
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
    return await this.prepareForHandle({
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

  async prepareForHandle(args: {
    handle: string
    checkLeader?: () => void
    baseEnv?: Record<string, string>
    prepareAuth?: boolean
  }): Promise<{ env: Record<string, string>; envToDelete: string[] }> {
    const baseEnv = {
      ...process.env,
      ...args.baseEnv
    }
    const prepareAuth = args.prepareAuth ? this.host.getPrepareAuth() : undefined
    const auth = prepareAuth ? await prepareAuth() : null
    const envToDelete = auth ? applyClaudeLaunchPreparation(baseEnv, auth) : []
    const shimDir = await ensureClaudeAgentTeamsShimDir()
    const shimBin = resolveClaudeAgentTeamsShimBin(baseEnv)
    args.checkLeader?.()
    const launch = this.teams.createLaunchEnv({
      leaderHandle: args.handle,
      baseEnv,
      shimDir,
      shimBin
    })
    const env = auth ? { ...auth.envPatch, ...launch.env } : launch.env
    return { env, envToDelete }
  }

  shareMcpEnv(leadEnv: Readonly<Record<string, string>>): void {
    this.teams.shareLeadMcpRelayEnv(leadEnv)
  }

  // Why: a leader handle that never binds to a PTY (lost pane race) has no exit
  // or close path to evict its team, so the abandoning caller must release it.
  releaseHandle(handle: string): void {
    this.teams.removeTeamForLeaderHandle(handle)
  }
}
