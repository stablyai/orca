import { delimiter } from 'node:path'
import { CLAUDE_REFUSED_CONFIG_DIRS_ENV } from '../../../../shared/agent-hook-listener/providers/claude/claude-hook-plugin'
import { getAgentLaunchExecutableName } from '../../../../shared/agent-launch/startup/agent-command-line-intent'
import { isTuiAgentEnabled } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import {
  getRefusedConfigDirsForHost,
  isAccountPluginRefused,
  resolveClaudeRefusalHostKey
} from '../../../claude/cli-capabilities/claude-account-refusals'
import { isWindowsGitBashShellPath } from '../../../pty/shell-startup/git-bash'
import type { BuildPtyHostEnvOptions } from './types'

function windowsPathToMsysDrivePath(folder: string): string {
  const normalized = folder.replace(/\\/g, '/')
  const match = normalized.match(/^([A-Za-z]):(?:\/(.*))?$/)
  if (!match) {
    return normalized
  }
  const rest = match[2] ?? ''
  return rest ? `/${match[1].toLowerCase()}/${rest}` : `/${match[1].toLowerCase()}`
}

function isGitBashPaneShell(shellPath: string | undefined): boolean {
  if (!shellPath) {
    return false
  }
  return shellPath.trim().toLowerCase() === 'git-bash' || isWindowsGitBashShellPath(shellPath)
}

function mergePluginDir(current: string | undefined, pluginDir: string, sep: string): string {
  const paths = current?.split(sep).filter(Boolean) ?? []
  if (!paths.includes(pluginDir)) {
    paths.push(pluginDir)
  }
  return paths.join(sep)
}

/** Drop an inherited Orca plugin path (named by `markerKey`) so a nested Orca's panes don't load another Orca's plugin. */
export function stripInheritedClaudePluginDir(
  env: Record<string, string>,
  markerKey: string
): void {
  const previous = env[markerKey] ?? process.env[markerKey]
  if (previous) {
    const paths = env.CLAUDE_CODE_PLUGIN_DIRS ?? process.env.CLAUDE_CODE_PLUGIN_DIRS
    if (paths?.split(delimiter).includes(previous)) {
      const remaining = paths.split(delimiter).filter((path) => path !== previous)
      // An empty override is needed only to strip an inherited Orca path merged later by a daemon.
      env.CLAUDE_CODE_PLUGIN_DIRS = remaining.join(delimiter)
    }
  }
}

export function applyClaudeAgentViewEnv(
  env: Record<string, string>,
  opts: BuildPtyHostEnvOptions
): void {
  stripInheritedClaudePluginDir(env, 'ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR')
  delete env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR
  delete env.ORCA_CLAUDE_CONFIG_DIR
  delete env[CLAUDE_REFUSED_CONFIG_DIRS_ENV]
  if (!opts.agentStatusHooksEnabled || !isTuiAgentEnabled('claude', opts.disabledTuiAgents)) {
    return
  }
  const hostKey = resolveClaudeRefusalHostKey({ isWsl: opts.isWsl, wslDistro: opts.wslDistro })
  const refusedDirs = getRefusedConfigDirsForHost(hostKey)
  if (refusedDirs.length > 0) {
    env[CLAUDE_REFUSED_CONFIG_DIRS_ENV] = opts.isWsl
      ? refusedDirs.join(':')
      : process.platform === 'win32' && isGitBashPaneShell(opts.shellPath)
        ? refusedDirs.map(windowsPathToMsysDrivePath).join(':')
        : refusedDirs.join(delimiter)
  }
  if (opts.claudeSubagentNavigationEnabled === false || opts.isWsl) {
    return
  }
  const cached = getClaudeAgentViewService(opts.userDataPath).read(env.CLAUDE_CONFIG_DIR)
  if (!cached) {
    return
  }
  env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR = cached.pluginDir
  env.ORCA_CLAUDE_CONFIG_DIR = cached.configDir
  if (isAccountPluginRefused(hostKey, cached.configDir)) {
    return
  }
  env.CLAUDE_CODE_PLUGIN_DIRS = mergePluginDir(
    env.CLAUDE_CODE_PLUGIN_DIRS ?? process.env.CLAUDE_CODE_PLUGIN_DIRS,
    cached.pluginDir,
    delimiter
  )
}

export function applyWslClaudeAgentViewEnv(
  env: Record<string, string>,
  claude: { pluginDir: string; configDir: string },
  opts: Pick<BuildPtyHostEnvOptions, 'wslDistro' | 'launchAgent' | 'launchCommand'>,
  launchCommandHint = opts.launchCommand
): void {
  env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR = claude.pluginDir
  env.ORCA_CLAUDE_CONFIG_DIR = claude.configDir
  const launchesClaude =
    opts.launchAgent === 'claude' ||
    (opts.launchAgent === undefined && getAgentLaunchExecutableName(launchCommandHint) === 'claude')
  if (!launchesClaude) {
    return
  }
  const hostKey = resolveClaudeRefusalHostKey({ isWsl: true, wslDistro: opts.wslDistro })
  if (isAccountPluginRefused(hostKey, env.CLAUDE_CONFIG_DIR?.trim() || claude.configDir)) {
    return
  }
  // Never merge Windows host process.env.CLAUDE_CODE_PLUGIN_DIRS into a WSL guest pane.
  env.CLAUDE_CODE_PLUGIN_DIRS = mergePluginDir(env.CLAUDE_CODE_PLUGIN_DIRS, claude.pluginDir, ':')
}
