import { delimiter } from 'node:path'
import { CLAUDE_HOOK_PLUGIN_DIR_ENV } from '../../../../shared/agent-hook-listener/providers/claude/claude-hook-plugin'
import { isTuiAgentEnabled } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import { readEnvironmentVariable } from '../../../../shared/shell/launch/environment-overlay'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { getClaudeHookPluginDir } from '../../../claude/hooks/claude-hook-plugin'
import type { WslHookRelayManager } from '../../../agent-hooks/wsl-relay/wsl-hook-relay-manager'
import type { BuildPtyHostEnvOptions } from './types'

const CLAUDE_CODE_PLUGIN_DIRS_ENV = 'CLAUDE_CODE_PLUGIN_DIRS'

function setClaudeCodePluginDirs(env: Record<string, string>, value: string): void {
  if (process.platform === 'win32') {
    for (const key of Object.keys(env)) {
      if (
        key !== CLAUDE_CODE_PLUGIN_DIRS_ENV &&
        key.toUpperCase() === CLAUDE_CODE_PLUGIN_DIRS_ENV
      ) {
        delete env[key]
      }
    }
  }
  env[CLAUDE_CODE_PLUGIN_DIRS_ENV] = value
}

/** Drop an inherited Orca plugin path (named by `markerKey`) so a nested Orca's panes don't load another Orca's plugin. */
export function stripInheritedClaudePluginDir(
  env: Record<string, string>,
  markerKey: string
): void {
  const previous = env[markerKey] ?? process.env[markerKey]
  if (previous) {
    const paths =
      readEnvironmentVariable(env, CLAUDE_CODE_PLUGIN_DIRS_ENV) ??
      process.env.CLAUDE_CODE_PLUGIN_DIRS
    if (paths?.split(delimiter).includes(previous)) {
      const remaining = paths.split(delimiter).filter((path) => path !== previous)
      // An empty override is needed only to strip an inherited Orca path merged later by a daemon.
      setClaudeCodePluginDirs(env, remaining.join(delimiter))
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
  if (
    !opts.agentStatusHooksEnabled ||
    opts.claudeSubagentNavigationEnabled === false ||
    opts.claudeSideloadRefused === true ||
    !isTuiAgentEnabled('claude', opts.disabledTuiAgents) ||
    opts.isWsl
  ) {
    return
  }
  const configDir = readEnvironmentVariable(env, 'CLAUDE_CONFIG_DIR')
  const cached = getClaudeAgentViewService(opts.userDataPath).read(configDir)
  if (!cached) {
    return
  }
  const existingPluginDirs =
    readEnvironmentVariable(env, CLAUDE_CODE_PLUGIN_DIRS_ENV) ??
    process.env.CLAUDE_CODE_PLUGIN_DIRS
  const paths = existingPluginDirs?.split(delimiter).filter(Boolean) ?? []
  if (!paths.includes(cached.pluginDir)) {
    paths.push(cached.pluginDir)
  }
  setClaudeCodePluginDirs(env, paths.join(delimiter))
  env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR = cached.pluginDir
  env.ORCA_CLAUDE_CONFIG_DIR = cached.configDir
}

export function applyClaudeHookPluginEnv(
  env: Record<string, string>,
  opts: BuildPtyHostEnvOptions
): void {
  if (
    opts.isWsl !== true &&
    opts.claudeSideloadRefused !== true &&
    isTuiAgentEnabled('claude', opts.disabledTuiAgents)
  ) {
    env[CLAUDE_HOOK_PLUGIN_DIR_ENV] = getClaudeHookPluginDir(opts.userDataPath)
  }
}

export function applyWslClaudeAgentViewEnv(
  env: Record<string, string>,
  opts: BuildPtyHostEnvOptions,
  wslHookRelay: WslHookRelayManager,
  distro: string | null
): void {
  if (
    opts.claudeSubagentNavigationEnabled === false ||
    opts.claudeSideloadRefused === true ||
    !isTuiAgentEnabled('claude', opts.disabledTuiAgents)
  ) {
    return
  }
  const claude = wslHookRelay.getClaudeAgentView(distro)
  if (claude) {
    env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR = claude.pluginDir
    env.ORCA_CLAUDE_CONFIG_DIR = claude.configDir
  }
}
