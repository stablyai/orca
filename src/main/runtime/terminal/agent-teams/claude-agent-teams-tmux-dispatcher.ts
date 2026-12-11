import {
  parseTmuxArgs,
  renderTmuxFormat,
  tmuxSendKeysText,
  tmuxValue
} from '../../../../shared/agent-launch/startup/claude-agent-teams-tmux-compat'
import { buildShellCommandFromArgv } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { describeUnconfirmedAgentStop } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import {
  formatContext,
  resolveSplitTarget,
  splitTeammate,
  updateMainVerticalAfterSplit
} from './claude-agent-teams-pane-layout'
import type { AgentTeam, AgentTeamsTerminalApi, TeamPane } from './claude-agent-teams-types'

type ResolvedTarget = { type: 'pane'; pane: TeamPane } | { type: 'window' }

// One argument is a shell command. Several arguments are tmux's direct invocation form.
function tmuxPaneCommand(positional: readonly string[]): string {
  return process.platform !== 'win32' && positional.length > 1
    ? buildShellCommandFromArgv(positional, 'posix')
    : positional.join(' ')
}

export class ClaudeAgentTeamsTmuxDispatcher {
  async dispatch(
    team: AgentTeam,
    command: string,
    args: string[],
    envPane: string,
    api: AgentTeamsTerminalApi
  ): Promise<string> {
    switch (command) {
      case '-V':
      case '-v':
        return 'tmux 3.4\n'
      case 'show-options':
      case 'show-option':
      case 'show':
        return this.showOptions(args)
      case 'display-message':
      case 'display':
      case 'displayp':
        return this.displayMessage(team, args, envPane)
      case 'split-window':
      case 'splitw':
        return await this.splitWindow(team, args, envPane, api)
      case 'respawn-pane':
      case 'respawnp':
        return await this.respawnPane(team, args, envPane, api)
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

  private showOptions(args: string[]): string {
    const parsed = parseTmuxArgs(args, ['-t'], ['-g', '-q', '-s', '-v', '-w'])
    const optionName = parsed.positional.at(-1) ?? ''
    if (optionName !== 'extended-keys') {
      throw new Error(`unsupported option: ${optionName}`)
    }
    return parsed.flags.has('-v') ? 'on\n' : 'extended-keys on\n'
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
    api: AgentTeamsTerminalApi
  ): Promise<string> {
    const parsed = parseTmuxArgs(
      args,
      ['-c', '-F', '-l', '-t'],
      ['-P', '-b', '-d', '-f', '-h', '-v']
    )
    const targetPane = this.resolvePane(team, tmuxValue(parsed, '-t') ?? envPane)
    const fakePaneId = `%${team.nextPaneNumber}`
    team.nextPaneNumber += 1
    const splitTarget = resolveSplitTarget(team, targetPane, parsed.flags.has('-h'))
    const { direction } = splitTarget
    const target = {
      direction,
      command: tmuxPaneCommand(parsed.positional) || undefined,
      fakePaneId
    }
    const pane = await splitTeammate(team, api, splitTarget.pane.handle, target, (split) => {
      const added: TeamPane = {
        fakePaneId,
        handle: split.handle,
        index: team.paneOrder.length,
        splitFromPane: splitTarget.pane.fakePaneId,
        splitDirection: direction
      }
      team.panes.set(fakePaneId, added)
      team.paneOrder.push(fakePaneId)
      return added
    })
    updateMainVerticalAfterSplit(team, fakePaneId, splitTarget)
    if (!parsed.flags.has('-P')) {
      return ''
    }
    return `${renderTmuxFormat(tmuxValue(parsed, '-F'), formatContext(team, pane), fakePaneId)}\n`
  }

  /** PTYs cannot swap programs: emulate Claude's cat-placeholder respawn by close/re-split.
   * Keep the fake pane id stable for later send-keys/kill-pane/list-panes commands. */
  private async respawnPane(
    team: AgentTeam,
    args: string[],
    envPane: string,
    api: AgentTeamsTerminalApi
  ): Promise<string> {
    const parsed = parseTmuxArgs(args, ['-c', '-e', '-t'], ['-k'])
    const pane = this.resolvePane(team, tmuxValue(parsed, '-t') ?? envPane)
    if (pane.fakePaneId === team.leaderPane) {
      throw new Error('refusing to respawn leader pane')
    }
    const command = tmuxPaneCommand(parsed.positional)
    if (!command) {
      return ''
    }
    if (pane.respawnBlockedReason) {
      throw new Error(pane.respawnBlockedReason)
    }
    const origin =
      (pane.splitFromPane ? team.panes.get(pane.splitFromPane) : undefined) ??
      team.panes.get(team.leaderPane)!
    const previousHandle = pane.handle
    const close = await api.closeTerminal(previousHandle)
    if (!close.ptyKilled) {
      pane.respawnBlockedReason = describeUnconfirmedAgentStop(close)
      throw new Error(pane.respawnBlockedReason)
    }
    try {
      const target = {
        direction: pane.splitDirection ?? 'horizontal',
        command,
        fakePaneId: pane.fakePaneId
      }
      await splitTeammate(team, api, origin.handle, target, (split) => {
        pane.handle = split.handle
      })
    } catch (error) {
      this.removePane(team, pane)
      throw error
    }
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
    const parsed = parseTmuxArgs(args, ['-t'], [])
    const pane = this.resolvePane(team, tmuxValue(parsed, '-t') ?? envPane)
    if (pane.fakePaneId === team.leaderPane) {
      throw new Error('refusing to kill leader pane')
    }
    const close = await api.closeTerminal(pane.handle)
    if (!close.ptyKilled) {
      throw new Error(describeUnconfirmedAgentStop(close))
    }
    this.removePane(team, pane)
    return ''
  }

  private removePane(team: AgentTeam, pane: TeamPane): void {
    team.panes.delete(pane.fakePaneId)
    team.paneOrder = team.paneOrder.filter((id) => id !== pane.fakePaneId)
    if (team.mainVertical?.lastColumnPane === pane.fakePaneId) {
      team.mainVertical.lastColumnPane =
        [...team.paneOrder].toReversed().find((id) => id !== team.leaderPane) ?? null
    }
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
