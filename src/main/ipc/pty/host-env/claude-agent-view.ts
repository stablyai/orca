import { delimiter } from 'node:path'
import { CLAUDE_HOOK_PLUGIN_DIR_ENV } from '../../../../shared/agent-hook-listener/providers/claude/claude-hook-plugin'
import { isTuiAgentEnabled } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import {
  canAttachClaudeHookPlugin,
  getClaudeHookPluginDir
} from '../../../claude/hooks/claude-hook-plugin'
import { isClaudeSideloadingRefused } from '../../../claude/configuration/claude-sideload-policy'
import { defaultClaudeConfigDir } from '../../../claude/structured/launch/claude-config-dir-pin'
import { readEnvironmentVariable } from '../../../../shared/shell/launch/environment-overlay'
import type { WslHookRelayManager } from '../../../agent-hooks/wsl-relay/wsl-hook-relay-manager'
import type { BuildPtyHostEnvOptions } from './types'

type ClaudePaneSideload = Pick<
  BuildPtyHostEnvOptions,
  'claudeSideloadRefused' | 'claudeHookPluginAttachable'
>

/** What a pane's spawn-time Claude config folder allows Orca to sideload. */
export async function readClaudePaneSideload(
  env: Record<string, string>,
  opts: { enabled: boolean; isWsl: boolean; userDataPath: string }
): Promise<ClaudePaneSideload> {
  if (!opts.enabled) {
    return { claudeSideloadRefused: false, claudeHookPluginAttachable: false }
  }
  const merged = { ...process.env, ...env }
  const [claudeSideloadRefused, claudeHookPluginAttachable] = await Promise.all([
    isClaudeSideloadingRefused({
      configDir: readEnvironmentVariable(env, 'CLAUDE_CONFIG_DIR', process.platform),
      env: merged,
      machineOnly: opts.isWsl
    }),
    opts.isWsl
      ? Promise.resolve(false)
      : canAttachClaudeHookPlugin(opts.userDataPath, defaultClaudeConfigDir(merged))
  ])
  return { claudeSideloadRefused, claudeHookPluginAttachable }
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

function appendClaudePluginDir(env: Record<string, string>, pluginDir: string): void {
  const paths =
    (env.CLAUDE_CODE_PLUGIN_DIRS ?? process.env.CLAUDE_CODE_PLUGIN_DIRS)
      ?.split(delimiter)
      .filter(Boolean) ?? []
  if (!paths.includes(pluginDir)) {
    paths.push(pluginDir)
  }
  env.CLAUDE_CODE_PLUGIN_DIRS = paths.join(delimiter)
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
  const cached = getClaudeAgentViewService(opts.userDataPath).read(env.CLAUDE_CONFIG_DIR)
  if (!cached) {
    return
  }
  appendClaudePluginDir(env, cached.pluginDir)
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
    const pluginDir = getClaudeHookPluginDir(opts.userDataPath)
    env[CLAUDE_HOOK_PLUGIN_DIR_ENV] = pluginDir
    // Pane-wide, so tmux windows and wrappers that skip the shell function still load it.
    if (opts.claudeHookPluginAttachable === true) {
      appendClaudePluginDir(env, pluginDir)
    }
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
