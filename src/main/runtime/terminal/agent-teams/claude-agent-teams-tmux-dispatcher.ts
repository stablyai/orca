import {
  parseTmuxArgs,
  parseTmuxEnvOverrides,
  renderTmuxFormat,
  tmuxPaneCommand,
  tmuxSendKeysText,
  tmuxValue
} from '../../../../shared/agent-launch/startup/claude-agent-teams-tmux-compat'
import { formatContext, removeTeamPane } from './claude-agent-teams-pane-layout'
import {
  closeTeammatePane,
  createSplitPane,
  respawnTeamPane
} from './claude-agent-teams-pane-lifecycle'
import type { AgentTeam, AgentTeamsTerminalApi, TeamPane } from './claude-agent-teams-types'

type ResolvedTarget = { type: 'pane'; pane: TeamPane } | { type: 'window' }

export class ClaudeAgentTeamsTmuxDispatcher {
  async dispatch(
    team: AgentTeam,
    command: string,
    args: string[],
    envPane: string,
    api: AgentTeamsTerminalApi,
    signal?: AbortSignal
  ): Promise<string> {
    switch (command) {
      case '-V':
      case '-v':
        return 'tmux 3.4\n'
      case 'show-options':
      case 'show-option':
      case 'show':
        return this.showOptions(team, args)
      case 'list-clients':
      case 'lsc':
        return this.listClients(team, args)
      case 'display-message':
      case 'display':
      case 'displayp':
        return this.displayMessage(team, args, envPane)
      case 'split-window':
      case 'splitw':
        return await this.splitWindow(team, args, envPane, api, signal)
      case 'respawn-pane':
      case 'respawnp':
        return await this.respawnPane(team, args, envPane, api, signal)
      case 'select-layout':
        return this.selectLayout(team, args, envPane)
      case 'resize-pane':
      case 'resizep':
        return ''
      case 'list-panes':
      case 'lsp':
        return this.listPanes(team, args, envPane)
      case 'send-keys':
      case 'send':
        return await this.sendKeys(team, args, envPane, api)
      case 'capture-pane':
      case 'capturep':
        return await this.capturePane(team, args, envPane, api)
      case 'select-pane':
      case 'selectp':
        return await this.selectPane(team, args, envPane, api)
      case 'kill-pane':
      case 'killp':
        return await this.killPane(team, args, envPane, api)
      case 'last-pane':
        return await this.lastPane(team, args, api)
      case 'set-option':
      case 'set':
      case 'set-window-option':
      case 'setw':
      case 'set-hook':
      case 'refresh-client':
      case 'attach-session':
      case 'detach-client':
      case 'source-file':
      case 'wait-for':
      case 'has-session':
      case 'has':
        return ''
      default:
        throw new Error(`unsupported command: ${command}`)
    }
  }

  private showOptions(team: AgentTeam, args: string[]): string {
    const parsed = parseTmuxArgs(
      args,
      ['-t'],
      ['-A', '-a', '-g', '-H', '-o', '-p', '-q', '-s', '-v', '-w']
    )
    const optionName = parsed.positional.at(-1) ?? ''
    const value =
      optionName === 'extended-keys'
        ? 'on'
        : optionName === 'default-shell'
          ? team.defaultShell
          : optionName === 'focus-events'
            ? 'off'
            : undefined
    if (value === undefined) {
      if (parsed.flags.has('-q')) {
        return ''
      }
      throw new Error(`unsupported option: ${optionName}`)
    }
    return parsed.flags.has('-v') ? `${value}\n` : `${optionName} ${value}\n`
  }

  private listClients(team: AgentTeam, args: string[]): string {
    const parsed = parseTmuxArgs(args, ['-F', '-t'], [])
    const leader = this.resolvePane(team, team.leaderPane)
    return `${renderTmuxFormat(tmuxValue(parsed, '-F'), formatContext(team, leader), `${team.sessionName}:`)}\n`
  }

  private displayMessage(team: AgentTeam, args: string[], envPane: string): string {
    const parsed = parseTmuxArgs(args, ['-F', '-t'], ['-p'])
    const target = this.resolvePaneOrWindow(team, tmuxValue(parsed, '-t') ?? envPane)
    const pane = target.type === 'window' ? this.resolvePane(team, envPane) : target.pane
    const format =
      parsed.positional.length > 0 ? parsed.positional.join(' ') : tmuxValue(parsed, '-F')
    return `${renderTmuxFormat(format, formatContext(team, pane), '')}\n`
  }

  private async splitWindow(
    team: AgentTeam,
    args: string[],
    envPane: string,
    api: AgentTeamsTerminalApi,
    signal?: AbortSignal
  ): Promise<string> {
    const parsed = parseTmuxArgs(
      args,
      ['-c', '-e', '-F', '-l', '-p', '-t'],
      ['-P', '-b', '-d', '-f', '-h', '-I', '-v', '-Z']
    )
    const targetPane = this.resolvePane(team, tmuxValue(parsed, '-t') ?? envPane)
    const pane = await createSplitPane(team, api, targetPane, {
      horizontal: parsed.flags.has('-h'),
      command: tmuxPaneCommand(parsed.positional, process.platform) || undefined,
      extraEnv: parseTmuxEnvOverrides(parsed.values.get('-e')),
      signal
    })
    if (!parsed.flags.has('-P')) {
      return ''
    }
    return `${renderTmuxFormat(tmuxValue(parsed, '-F'), formatContext(team, pane), pane.fakePaneId)}\n`
  }

  /** PTYs cannot swap programs: emulate Claude's cat-placeholder respawn by close/re-split.
   * Keep the fake pane id stable for later send-keys/kill-pane/list-panes commands. */
  private async respawnPane(
    team: AgentTeam,
    args: string[],
    envPane: string,
    api: AgentTeamsTerminalApi,
    signal?: AbortSignal
  ): Promise<string> {
    const parsed = parseTmuxArgs(args, ['-c', '-e', '-t'], ['-k'])
    const pane = this.resolvePane(team, tmuxValue(parsed, '-t') ?? envPane)
    if (pane.fakePaneId === team.leaderPane) {
      throw new Error('refusing to respawn leader pane')
    }
    const command = tmuxPaneCommand(parsed.positional, process.platform)
    if (!command) {
      return ''
    }
    if (pane.respawnBlockedReason) {
      throw new Error(pane.respawnBlockedReason)
    }
    await respawnTeamPane(team, api, pane, {
      command,
      extraEnv: parseTmuxEnvOverrides(parsed.values.get('-e')),
      signal
    })
    return ''
  }

  private selectLayout(team: AgentTeam, args: string[], envPane: string): string {
    const parsed = parseTmuxArgs(args, ['-t'], [])
    const layout = parsed.positional[0] ?? ''
    if (layout === 'main-vertical') {
      const target = this.resolvePaneOrWindow(team, tmuxValue(parsed, '-t') ?? envPane)
      const targetPane = target.type === 'pane' ? target.pane : null
      team.mainVertical = {
        mainPane: team.leaderPane,
        lastColumnPane:
          team.mainVertical?.lastColumnPane ??
          (targetPane && targetPane.fakePaneId !== team.leaderPane ? targetPane.fakePaneId : null)
      }
    } else if (layout) {
      team.mainVertical = null
    }
    return ''
  }

  private listPanes(team: AgentTeam, args: string[], envPane: string): string {
    const parsed = parseTmuxArgs(args, ['-F', '-t'], [])
    this.resolvePaneOrWindow(team, tmuxValue(parsed, '-t') ?? envPane)
    return team.paneOrder
      .map((paneId) => {
        const pane = team.panes.get(paneId)!
        return renderTmuxFormat(tmuxValue(parsed, '-F'), formatContext(team, pane), pane.fakePaneId)
      })
      .join('\n')
      .concat('\n')
  }

  private async sendKeys(
    team: AgentTeam,
    args: string[],
    envPane: string,
    api: AgentTeamsTerminalApi
  ): Promise<string> {
    const parsed = parseTmuxArgs(args, ['-t'], ['-l'])
    const pane = this.resolvePane(team, tmuxValue(parsed, '-t') ?? envPane)
    const text = tmuxSendKeysText(parsed.positional, parsed.flags.has('-l'))
    if (text) {
      await api.sendTerminal(pane.handle, { text }, { inputKind: 'orchestration' })
    }
    return ''
  }

  private async capturePane(
    team: AgentTeam,
    args: string[],
    envPane: string,
    api: AgentTeamsTerminalApi
  ): Promise<string> {
    const parsed = parseTmuxArgs(args, ['-E', '-S', '-t'], ['-J', '-N', '-p'])
    const pane = this.resolvePane(team, tmuxValue(parsed, '-t') ?? envPane)
    const read = await api.readTerminal(pane.handle, { limit: 1000 })
    const text = read.tail.join('\n')
    return parsed.flags.has('-p') ? `${text}\n` : ''
  }

  private async selectPane(
    team: AgentTeam,
    args: string[],
    envPane: string,
    api: AgentTeamsTerminalApi
  ): Promise<string> {
    const parsed = parseTmuxArgs(args, ['-P', '-T', '-t'], [])
    if (tmuxValue(parsed, '-P') || tmuxValue(parsed, '-T')) {
      return ''
    }
    const pane = this.resolvePane(team, tmuxValue(parsed, '-t') ?? envPane)
    team.previouslyFocusedPane = envPane
    await api.focusTerminal(pane.handle)
    return ''
  }

  private async killPane(
    team: AgentTeam,
    args: string[],
    envPane: string,
    api: AgentTeamsTerminalApi
  ): Promise<string> {
    const parsed = parseTmuxArgs(args, ['-t'], ['-a'])
    if (parsed.flags.has('-a')) {
      throw new Error('unsupported flag: -a')
    }
    const pane = this.resolvePane(team, tmuxValue(parsed, '-t') ?? envPane)
    if (pane.fakePaneId === team.leaderPane) {
      throw new Error('refusing to kill leader pane')
    }
    const closed = await closeTeammatePane(api, pane, 'kill')
    if (!closed.ok) {
      throw new Error(closed.reason)
    }
    removeTeamPane(team, pane.fakePaneId)
    return ''
  }

  private async lastPane(
    team: AgentTeam,
    args: string[],
    api: AgentTeamsTerminalApi
  ): Promise<string> {
    parseTmuxArgs(args, ['-t'], [])
    const pane = team.previouslyFocusedPane ? team.panes.get(team.previouslyFocusedPane) : null
    if (pane) {
      await api.focusTerminal(pane.handle)
    }
    return ''
  }

  private resolvePaneOrWindow(team: AgentTeam, target: string): ResolvedTarget {
    if (target.includes(':') || target === team.sessionName || target.startsWith('@')) {
      return { type: 'window' }
    }
    return { type: 'pane', pane: this.resolvePane(team, target) }
  }

  private resolvePane(team: AgentTeam, target: string): TeamPane {
    const pane = team.panes.get(target)
    if (!pane) {
      throw new Error(`unknown pane: ${target}`)
    }
    return pane
  }
}
