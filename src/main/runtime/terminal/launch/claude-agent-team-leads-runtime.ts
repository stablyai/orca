import type { TerminalIdentityReadContext } from '../query/terminal-identity-read-context'
import { OrcaRuntimeWithSplitPaneInMain } from './terminal-split-in-main'
import type {
  AgentTeamsTmuxCompatRequest,
  AgentTeamsTmuxCompatResponse
} from '../agent-teams/claude-agent-teams-types'
import {
  ensureClaudeAgentTeamsShimDir,
  resolveClaudeAgentTeamsShimBin
} from './claude-agent-teams-shim-env'
import { applyClaudeLaunchPreparation } from '../../../claude-accounts/runtime-auth/environment'
import { LAUNCH_ACCOUNT_GRANT_ENV } from '../../../../shared/agent-accounts/launch-account-pin'
import { TERMINAL_HANDLE_STALE_ERROR } from '../identity/terminal-identity-probe'

export abstract class OrcaRuntimeWithClaudeAgentTeamLeads extends OrcaRuntimeWithSplitPaneInMain {
  abstract getTerminalHandleForPaneKey(
    paneKey: string,
    context?: TerminalIdentityReadContext
  ): string | null

  async handleAgentTeamsTmuxCompat(
    request: AgentTeamsTmuxCompatRequest,
    signal?: AbortSignal
  ): Promise<AgentTeamsTmuxCompatResponse> {
    return await this.claudeAgentTeams.handleTmuxCompat(
      request,
      {
        splitTerminal: (handle, opts) => this.splitTerminal(handle, opts),
        allocateTerminalHandle: () => this.createPreAllocatedTerminalHandle(),
        readTerminal: (handle, opts) => this.readTerminal(handle, opts),
        sendTerminal: (handle, action, options) => this.sendTerminal(handle, action, options),
        focusTerminal: (handle) => this.terminalFocus.focus(handle),
        closeTerminal: (handle) => this.closeTerminal(handle),
        showTerminal: (handle) => this.showTerminal(handle),
        probeTerminalSource: (handle) => {
          const livePty = this.getLivePtyForHandle(handle)
          if (livePty) {
            if (livePty.pty.connected) {
              return 'live'
            }
            return this.getPtyLivenessVerdict(livePty.pty.ptyId)?.status === 'exited'
              ? 'exited'
              : 'unavailable'
          }
          const retainedPtyId = this.handles.get(handle)?.ptyId
          if (retainedPtyId && this.getPtyLivenessVerdict(retainedPtyId)?.status === 'exited') {
            return 'exited'
          }
          try {
            this.getLiveLeafForHandle(handle)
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

  async prepareClaudeAgentTeamsLeader(args: {
    paneKey: string
    admit?: (ptyId: string) => Promise<void>
    baseEnv?: Record<string, string>
    prepareAuth?: boolean
  }): Promise<{ env: Record<string, string>; envToDelete: string[] }> {
    const handle = this.getTerminalHandleForPaneKey(args.paneKey)
    if (!handle) {
      throw new Error('claude_agent_teams_requires_orca_terminal')
    }
    const livePtyId = () => {
      const id =
        this.getLivePtyForHandle(handle)?.pty.ptyId ?? this.getLiveLeafForHandle(handle).leaf.ptyId
      return id && this.getPtyLivenessVerdict(id)?.status !== 'exited' ? id : null
    }
    const ptyId = livePtyId()
    if (!ptyId) {
      throw new Error(TERMINAL_HANDLE_STALE_ERROR)
    }
    const incarnation = this.ptysById.get(ptyId)?.incarnationId
    await args.admit?.(ptyId)
    return await this.prepareClaudeAgentTeamsLeaderForHandle({
      handle,
      checkLeader: () => {
        if (
          this.getTerminalHandleForPaneKey(args.paneKey) !== handle ||
          livePtyId() !== ptyId ||
          this.ptysById.get(ptyId)?.incarnationId !== incarnation
        ) {
          throw new Error(TERMINAL_HANDLE_STALE_ERROR)
        }
      },
      baseEnv: args.baseEnv,
      prepareAuth: args.prepareAuth
    })
  }

  async prepareClaudeAgentTeamsLeaderForHandle(args: {
    handle: string
    checkLeader?: () => void
    baseEnv?: Record<string, string>
    prepareAuth?: boolean
  }): Promise<{ env: Record<string, string>; envToDelete: string[] }> {
    const baseEnv = {
      ...process.env,
      ...args.baseEnv
    }
    // A granted lead already runs on its grant's login, as a pinned `claude` skips the host's.
    const auth =
      args.prepareAuth && this.prepareClaudeAuth && !baseEnv[LAUNCH_ACCOUNT_GRANT_ENV]
        ? await this.prepareClaudeAuth()
        : null
    const envToDelete = auth ? applyClaudeLaunchPreparation(baseEnv, auth) : []
    const shimDir = await ensureClaudeAgentTeamsShimDir()
    const shimBin = resolveClaudeAgentTeamsShimBin(baseEnv)
    args.checkLeader?.()
    const launch = this.claudeAgentTeams.createLaunchEnv({
      leaderHandle: args.handle,
      baseEnv,
      shimDir,
      shimBin
    })
    const env = auth ? { ...auth.envPatch, ...launch.env } : launch.env
    return { env, envToDelete }
  }

  shareClaudeAgentTeamsLeadMcpEnv(leadEnv: Readonly<Record<string, string>>): void {
    this.claudeAgentTeams.shareLeadMcpRelayEnv(leadEnv)
  }

  // Why: a leader handle that never binds to a PTY (lost pane race) has no exit
  // or close path to evict its team, so the abandoning caller must release it.
  releaseClaudeAgentTeamsLeaderForHandle(handle: string): void {
    this.claudeAgentTeams.removeTeamForLeaderHandle(handle)
  }
}
