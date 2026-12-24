import { randomBytes, randomUUID } from 'node:crypto'
import {
  CLAUDE_AGENT_TEAMS_TMUX_DIR,
  splitTmuxCommand
} from '../../../../shared/agent-launch/startup/claude-agent-teams-tmux-compat'
import { errorMessage } from '../../../../shared/errors/error-message'
import type { ClaudeAgentTeamsTmuxDispatcher } from './claude-agent-teams-tmux-dispatcher'
import { resolvePathEnvKey } from '../../../pty/environment/windows-path-segment-merge'
import { teammateMcpRelayEnv } from '../../../mcp-servers/terminal/agent-teams-teammate-mcp-env'
import { grantedLeadTeammateEnv } from '../../../../shared/agent-accounts/launch-account-pin'
import type {
  AgentTeam,
  AgentTeamsLaunchEnv,
  AgentTeamsTerminalApi,
  AgentTeamsTmuxCompatRequest,
  AgentTeamsTmuxCompatResponse,
  TeamPane
} from './claude-agent-teams-types'

const UNSERIALIZED_TMUX_COMMANDS = new Set([
  '-V',
  '-v',
  'show-options',
  'show-option',
  'show',
  'list-clients',
  'lsc',
  'resize-pane',
  'resizep',
  'set-option',
  'set',
  'set-window-option',
  'setw',
  'set-hook',
  'refresh-client',
  'attach-session',
  'detach-client',
  'source-file',
  'wait-for',
  'has-session',
  'has'
])

export class ClaudeAgentTeamsService {
  private readonly teams = new Map<string, AgentTeam>()
  private dispatcherPromise: Promise<ClaudeAgentTeamsTmuxDispatcher> | null = null

  private getDispatcher(): Promise<ClaudeAgentTeamsTmuxDispatcher> {
    if (!this.dispatcherPromise) {
      this.dispatcherPromise = import('./claude-agent-teams-tmux-dispatcher')
        .then(({ ClaudeAgentTeamsTmuxDispatcher }) => new ClaudeAgentTeamsTmuxDispatcher())
        .catch((error: unknown) => {
          this.dispatcherPromise = null
          throw error
        })
    }
    return this.dispatcherPromise
  }

  createLaunchEnv(args: {
    leaderHandle: string
    baseEnv: Record<string, string | undefined>
    shimDir: string
    /** Absolute path only; null leaves the var unset so the shim refuses to guess a cwd-relative CLI. */
    shimBin: string | null
  }): AgentTeamsLaunchEnv {
    const teamId = `team-${randomUUID()}`
    const token = randomBytes(32).toString('base64url')
    const leaderPane = '%1'
    // Preserve Windows Path casing or the shim would replace the launch PATH.
    const pathKey = resolvePathEnvKey(args.baseEnv, process.platform)
    const pathValue = [args.shimDir, args.baseEnv[pathKey]]
      .filter(Boolean)
      .join(process.platform === 'win32' ? ';' : ':')
    const tmuxValue = `${CLAUDE_AGENT_TEAMS_TMUX_DIR}${teamId},0,1`
    const env: Record<string, string> = {
      CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1',
      [pathKey]: pathValue,
      TMUX: tmuxValue,
      TMUX_PANE: leaderPane,
      TERM: 'screen-256color',
      COLORTERM: args.baseEnv.COLORTERM || 'truecolor',
      ORCA_AGENT_TEAMS_TEAM_ID: teamId,
      ORCA_AGENT_TEAMS_TOKEN: token,
      ORCA_AGENT_TEAMS_LEADER_PANE: leaderPane,
      ORCA_AGENT_TEAMS_SHIM_DIR: args.shimDir
    }
    if (args.shimBin) {
      env.ORCA_AGENT_TEAMS_SHIM_BIN = args.shimBin
    }
    if (args.baseEnv.ORCA_PAIRING_CODE) {
      env.ORCA_PAIRING_CODE = args.baseEnv.ORCA_PAIRING_CODE
    }
    if (args.baseEnv.ORCA_ENVIRONMENT) {
      env.ORCA_ENVIRONMENT = args.baseEnv.ORCA_ENVIRONMENT
    }
    Object.assign(env, teammateMcpRelayEnv(args.baseEnv))

    const leader: TeamPane = { fakePaneId: leaderPane, handle: args.leaderHandle, index: 0 }
    this.teams.set(teamId, {
      teamId,
      token,
      leaderPane,
      leaderHandle: args.leaderHandle,
      sessionName: 'orca',
      windowIndex: '0',
      tmuxValue,
      defaultShell:
        args.baseEnv.SHELL?.trim() ||
        (process.platform === 'win32'
          ? args.baseEnv.ComSpec?.trim() || 'cmd.exe'
          : process.env.SHELL?.trim() || '/bin/sh'),
      baseEnv: { ...env, ...grantedLeadTeammateEnv(args.baseEnv) },
      panes: new Map([[leaderPane, leader]]),
      startingHandles: new Set(),
      paneOrder: [leaderPane],
      nextPaneNumber: 2,
      mainVertical: null,
      previouslyFocusedPane: null,
      queue: Promise.resolve()
    })
    return { teamId, token, leaderPane, env }
  }

  /** A lead's spawn gave its terminal the host's MCP servers after its team was made (a plain
   *  `claude --teammate-mode auto`): its teammates get the relay env they need from it too. */
  shareLeadMcpRelayEnv(leadEnv: Readonly<Record<string, string | undefined>>): void {
    const team = this.teams.get(leadEnv.ORCA_AGENT_TEAMS_TEAM_ID ?? '')
    if (team && team.token === leadEnv.ORCA_AGENT_TEAMS_TOKEN) {
      Object.assign(team.baseEnv, teammateMcpRelayEnv(leadEnv))
    }
  }

  releaseTeam(teamId: string): void {
    this.teams.delete(teamId)
  }

  removeTeamForLeaderHandle(handle: string): void {
    for (const [teamId, team] of this.teams) {
      if (team.leaderHandle === handle) {
        this.teams.delete(teamId)
      }
    }
  }

  /** Whether a team's lead or one of its teammates runs in this terminal. */
  holdsHandle(handle: string): boolean {
    for (const team of this.teams.values()) {
      if (
        team.leaderHandle === handle ||
        team.startingHandles.has(handle) ||
        [...team.panes.values()].some((pane) => pane.handle === handle)
      ) {
        return true
      }
    }
    return false
  }

  getActiveTeamCount(): number {
    return this.teams.size
  }

  async handleTmuxCompat(
    request: AgentTeamsTmuxCompatRequest,
    api: AgentTeamsTerminalApi,
    signal?: AbortSignal
  ): Promise<AgentTeamsTmuxCompatResponse> {
    try {
      const team = this.resolveAuthorizedTeam(request)
      const { command, args } = splitTmuxCommand(request.argv)
      const dispatcher = await this.getDispatcher()
      const run = async (): Promise<string> => {
        if (signal?.aborted) {
          throw new Error('command aborted')
        }
        if (this.teams.get(request.teamId) !== team) {
          throw new Error('stale or unauthorized agent team')
        }
        if (!team.panes.has(request.envPane)) {
          throw new Error(`unknown pane: ${request.envPane}`)
        }
        return await dispatcher.dispatch(team, command, args, request.envPane, api, signal)
      }
      const stdout = UNSERIALIZED_TMUX_COMMANDS.has(command)
        ? await run()
        : await this.enqueueTeamCommand(team, run, signal)
      return { ok: true, stdout, stderr: '', exitCode: 0 }
    } catch (error) {
      const message = errorMessage(error)
      return { ok: false, stdout: '', stderr: `tmux: ${message}\n`, exitCode: 1 }
    }
  }

  private resolveAuthorizedTeam(request: AgentTeamsTmuxCompatRequest): AgentTeam {
    const team = this.teams.get(request.teamId)
    if (!team || team.token !== request.token) {
      throw new Error('stale or unauthorized agent team')
    }
    return team
  }

  private enqueueTeamCommand<T>(
    team: AgentTeam,
    run: () => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    if (signal?.aborted) {
      return Promise.reject(new Error('command aborted'))
    }
    const previous = team.queue
    const execute = (): Promise<T> => {
      if (signal?.aborted) {
        return Promise.reject(new Error('command aborted'))
      }
      return run()
    }
    const queued = previous.then(execute, execute)
    team.queue = queued.then(
      () => undefined,
      () => undefined
    )
    if (!signal) {
      return queued
    }
    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => {
        reject(new Error('command aborted'))
      }
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
      queued.then(
        (value) => {
          signal.removeEventListener('abort', onAbort)
          resolve(value)
        },
        (error: unknown) => {
          signal.removeEventListener('abort', onAbort)
          reject(error)
        }
      )
    })
  }
}
