import type {
  ptyHookSettings,
  PtyHookSelection
} from '../../agent-hooks/installation/agent-hook-host-settings'
import { delimiter } from 'node:path'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { CLAUDE_HOOK_PLUGIN_DIR_ENV } from '#shared/agent-hook-listener/providers/claude/claude-hook-plugin'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import { getClaudeAgentViewService } from '../../claude/agent-view/agent-view-service'
import { getClaudeHookPluginDir, hasClaudeHookPlugin } from '../../claude/hooks/claude-hook-plugin'
import { isClaudeSideloadingRefused } from '../../claude/configuration/claude-sideload-policy'
import type { WslHookRelayManager } from '../../agent-hooks/wsl-relay/wsl-hook-relay-manager'
import type { BuildPtyHostEnvOptions } from './types'

export async function prepareClaudePluginEnv(
  env: Record<string, string>,
  hooks: ReturnType<typeof ptyHookSettings>,
  isWsl: boolean
) {
  const reuse = hooks.reuseHook('claude')
  if (!hooks.enabled || (!hooks.claudeEnabled && !reuse)) {
    return {}
  }
  const configDir = readEnvironmentVariable(env, 'CLAUDE_CONFIG_DIR', process.platform)
  let existingClaudeHookPlugin = false
  let existingClaudeAgentView
  if (reuse && !isWsl) {
    const view = getClaudeAgentViewService()
    const installed = await withTimeout(
      Promise.all([
        hasClaudeHookPlugin(),
        hooks.settings?.claudeSubagentNavigationEnabled !== false && view.readInstalled(configDir)
      ]),
      100,
      undefined
    )
    if (!installed || (!installed[0] && !installed[1])) {
      return {}
    }
    existingClaudeHookPlugin = installed[0]
    existingClaudeAgentView = installed[1] || undefined
  }
  const claudeSideloadRefused = await isClaudeSideloadingRefused({
    configDir,
    env: { ...process.env, ...env },
    machineOnly: isWsl
  })
  return { claudeSideloadRefused, existingClaudeHookPlugin, existingClaudeAgentView }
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
  opts: BuildPtyHostEnvOptions & PtyHookSelection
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
  const cached =
    opts.existingClaudeAgentView ??
    getClaudeAgentViewService(opts.userDataPath).read(env.CLAUDE_CONFIG_DIR)
  if (!cached) {
    return
  }
  const paths =
    (env.CLAUDE_CODE_PLUGIN_DIRS ?? process.env.CLAUDE_CODE_PLUGIN_DIRS)
      ?.split(delimiter)
      .filter(Boolean) ?? []
  if (!paths.includes(cached.pluginDir)) {
    paths.push(cached.pluginDir)
  }
  env.CLAUDE_CODE_PLUGIN_DIRS = paths.join(delimiter)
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
