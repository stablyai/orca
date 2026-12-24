import type {
  AgentTeamsTerminalApi,
  AgentTeamsTmuxCompatRequest,
  AgentTeamsTmuxCompatResponse
} from '../agent-teams/claude-agent-teams-types'
import type { ClaudeAgentTeamsService } from '../agent-teams/claude-agent-teams-service'
import {
  ensureClaudeAgentTeamsShimDir,
  resolveClaudeAgentTeamsShimBin
} from './claude-agent-teams-shim-env'
import { applyClaudeLaunchPreparation } from '../../../claude-accounts/runtime-auth/environment'
import { TERMINAL_HANDLE_STALE_ERROR } from '../identity/terminal-identity-probe'
import type { PtyIncarnationId } from '../../../../shared/terminal/pty/lifecycle/pty-incarnation'
import type { PtyLivenessVerdict } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import type { PrepareClaudeAuth } from '../../../ipc/pty/host-env/types'
import type { TerminalHandleLeaf, TerminalHandlePty } from '../identity/terminal-handle-records'

export type ClaudeAgentTeamsTerminalHost = {
  /** The terminal actions a team's fake tmux drives its panes with. */
  terminalApi: Omit<AgentTeamsTerminalApi, 'probeTerminalSource'>
  getTerminalHandleForPaneKey(paneKey: string): string | null
  getLivePtyForHandle(handle: string): TerminalHandlePty | null
  /** Throws when the handle no longer names a pane. */
  getLiveLeafForHandle(handle: string): TerminalHandleLeaf
  /** The PTY a handle names or last named. */
  getRetainedPtyId(handle: string): string | null | undefined
  getPtyIncarnationId(ptyId: string): PtyIncarnationId | null | undefined
  getPtyLivenessVerdict(ptyId: string): PtyLivenessVerdict | null
  getPrepareAuth(): PrepareClaudeAuth | undefined
}

/** Runs Claude Agent Teams in Orca panes: launches the leader and answers its tmux calls. */
export class ClaudeAgentTeamsTerminals {
  constructor(
    private readonly teams: ClaudeAgentTeamsService,
    private readonly host: ClaudeAgentTeamsTerminalHost
  ) {}

  async handleTmuxCompat(
    request: AgentTeamsTmuxCompatRequest,
    signal?: AbortSignal
  ): Promise<AgentTeamsTmuxCompatResponse> {
    return await this.teams.handleTmuxCompat(
      request,
      {
        ...this.host.terminalApi,
        probeTerminalSource: (handle) => {
          const livePty = this.host.getLivePtyForHandle(handle)
          if (livePty) {
            if (livePty.pty.connected) {
              return 'live'
            }
            return this.host.getPtyLivenessVerdict(livePty.pty.ptyId)?.status === 'exited'
              ? 'exited'
              : 'unavailable'
          }
          const retainedPtyId = this.host.getRetainedPtyId(handle)
          if (
            retainedPtyId &&
            this.host.getPtyLivenessVerdict(retainedPtyId)?.status === 'exited'
          ) {
            return 'exited'
          }
          try {
            this.host.getLiveLeafForHandle(handle)
            return 'live'
          } catch (error) {
            return error instanceof Error && error.message === TERMINAL_HANDLE_STALE_ERROR
              ? 'unavailable'
              : 'live'
          }
        }
      },
      signal
    )
  }

  async prepareLeader(args: {
    paneKey: string
    admit?: (ptyId: string) => Promise<void>
    baseEnv?: Record<string, string>
    prepareAuth?: boolean
  }): Promise<{ env: Record<string, string>; envToDelete: string[] }> {
    const handle = this.host.getTerminalHandleForPaneKey(args.paneKey)
    if (!handle) {
      throw new Error('claude_agent_teams_requires_orca_terminal')
    }
    const livePtyId = () => {
      const id =
        this.host.getLivePtyForHandle(handle)?.pty.ptyId ??
        this.host.getLiveLeafForHandle(handle).leaf.ptyId
      return id && this.host.getPtyLivenessVerdict(id)?.status !== 'exited' ? id : null
    }
    const ptyId = livePtyId()
    if (!ptyId) {
      throw new Error(TERMINAL_HANDLE_STALE_ERROR)
    }
    const incarnation = this.host.getPtyIncarnationId(ptyId)
    await args.admit?.(ptyId)
    return await this.prepareLeaderForHandle({
      handle,
      checkLeader: () => {
        if (
          this.host.getTerminalHandleForPaneKey(args.paneKey) !== handle ||
          livePtyId() !== ptyId ||
          this.host.getPtyIncarnationId(ptyId) !== incarnation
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

  shareLeadMcpEnv(leadEnv: Readonly<Record<string, string>>): void {
    this.teams.shareLeadMcpRelayEnv(leadEnv)
  }

  // Why: a leader handle that never binds to a PTY (lost pane race) has no exit
  // or close path to evict its team, so the abandoning caller must release it.
  releaseLeaderForHandle(handle: string): void {
    this.teams.removeTeamForLeaderHandle(handle)
  }
}
