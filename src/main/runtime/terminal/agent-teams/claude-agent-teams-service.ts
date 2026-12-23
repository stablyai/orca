import { randomBytes, randomUUID } from 'node:crypto'
import {
  CLAUDE_AGENT_TEAMS_TMUX_DIR,
  splitTmuxCommand
} from '../../../../shared/agent-launch/startup/claude-agent-teams-tmux-compat'
import type { ClaudeAgentTeamsTmuxDispatcher } from './claude-agent-teams-tmux-dispatcher'
import { resolvePathEnvKey } from '../../../pty/environment/windows-path-segment-merge'
import { teammateMcpRelayEnv } from '../../../mcp-servers/terminal/agent-teams-teammate-mcp-env'
import { applyClaudeLaunchPreparation } from '../../../claude-accounts/runtime-auth/environment'
import type { ClaudeRuntimeAuthPreparation } from '../../../claude-accounts/runtime-auth/runtime-auth-types'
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
    /** Leader-resolved settings/auth env propagated to both the leader and spawned teammate panes. */
    extraEnv?: Record<string, string>
    /** Teammate-only env stored in team.baseEnv without polluting the leader's launch.env or saved launchConfig.agentEnv. */
    teamOnlyEnv?: Record<string, string>
    /** Inherited env keys teammates must drop (e.g. scrubbed global proxy aliases and OAuth token). */
    envToDelete?: string[]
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
    const withoutPath = (record: Record<string, string> | undefined): Record<string, string> =>
      record
        ? Object.fromEntries(
            Object.entries(record).filter(([key]) =>
              process.platform === 'win32' ? key.toLowerCase() !== 'path' : key !== pathKey
            )
          )
        : {}
    // Drop any PATH spelling from extraEnv/teamOnlyEnv because `pathValue` already incorporates `args.baseEnv[pathKey]`.
    const extraEnv = withoutPath(args.extraEnv)
    const teamOnlyEnv = withoutPath(args.teamOnlyEnv)
    const env: Record<string, string> = {
      ...extraEnv,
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
    const relayEnv = teammateMcpRelayEnv(args.baseEnv)
    Object.assign(env, relayEnv)
    // Spread teamOnlyEnv before env so freshly prepared auth.envPatch in extraEnv/env beats stale caller account vars.
    const teamBaseEnv: Record<string, string> = { ...teamOnlyEnv, ...env, ...relayEnv }
    const relayKeys = new Set(Object.keys(relayEnv))
    const filteredEnvToDelete = args.envToDelete?.filter((key) => !relayKeys.has(key))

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
      baseEnv: teamBaseEnv,
      ...(filteredEnvToDelete && filteredEnvToDelete.length > 0
        ? { envToDelete: [...filteredEnvToDelete] }
        : {}),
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

  /** A lead's spawn gave its terminal MCP relay and/or account routing after its team was made:
   *  teammates inherit both so they share the leader's relay and prepared Claude account. */
  shareLeadMcpRelayEnv(
    leadEnv: Readonly<Record<string, string | undefined>>,
    claudeAuth?: Pick<ClaudeRuntimeAuthPreparation, 'envPatch' | 'provenance'> | null
  ): void {
    const team = this.teams.get(leadEnv.ORCA_AGENT_TEAMS_TEAM_ID ?? '')
    if (
      team &&
      team.token === leadEnv.ORCA_AGENT_TEAMS_TOKEN &&
      leadEnv.TMUX_PANE === team.leaderPane
    ) {
      const relayEnv = teammateMcpRelayEnv(leadEnv)
      Object.assign(team.baseEnv, relayEnv)
      const addedKeys = new Set(Object.keys(relayEnv))
      const authDeletions: string[] = []
      if (claudeAuth) {
        authDeletions.push(...applyClaudeLaunchPreparation(team.baseEnv, claudeAuth))
        for (const key of Object.keys(claudeAuth.envPatch)) {
          addedKeys.add(key)
        }
        if (claudeAuth.provenance.startsWith('profile:')) {
          authDeletions.push('CLAUDE_CODE_OAUTH_TOKEN')
        }
      }
      if (team.envToDelete && addedKeys.size > 0) {
        team.envToDelete = team.envToDelete.filter((key) => !addedKeys.has(key))
      }
      if (authDeletions.length > 0) {
        team.envToDelete = [...new Set([...(team.envToDelete ?? []), ...authDeletions])]
      }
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
      const message = error instanceof Error ? error.message : String(error)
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
