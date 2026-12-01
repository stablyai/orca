import { delimiter } from 'node:path'
import { isTuiAgentEnabled } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import {
  claudeAccountRefusals,
  type ClaudeRefusalAccount,
  type ClaudeRefusalHost
} from '../../../claude/cli-capabilities/claude-account-refusals'
import { defaultClaudeConfigDir } from '../../../claude/structured/launch/claude-config-dir-pin'
import { getClaudeHookPluginDir } from '../../../claude/hooks/claude-hook-plugin'
import { getSelectedClaudeAccountIdForTarget } from '../../../claude-accounts/selection/runtime-selection'
import { wslClaudeProfile } from '../../../claude-accounts/profiles/wsl/claude-profile-wsl-paths'
import { getCachedWslHome } from '../../../wsl/discovery/wsl-home-cache'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { BuildPtyHostEnvOptions } from './types'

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
  delete env.ORCA_CLAUDE_REFUSED_CONFIG_DIRS
  if (
    !opts.agentStatusHooksEnabled ||
    !isTuiAgentEnabled('claude', opts.disabledTuiAgents) ||
    opts.isWsl
  ) {
    return
  }
  const cached =
    opts.claudeSubagentNavigationEnabled === false
      ? undefined
      : getClaudeAgentViewService(opts.userDataPath).read(env.CLAUDE_CONFIG_DIR)
  const account = {
    folder: defaultClaudeConfigDir(env),
    explicit: Boolean(env.CLAUDE_CONFIG_DIR?.trim())
  }
  applyClaudeRefusedConfigDirsEnv(
    env,
    'local',
    account,
    cached?.pluginDir ?? getClaudeHookPluginDir(opts.userDataPath)
  )
  if (!cached) {
    return
  }
  const paths =
    (env.CLAUDE_CODE_PLUGIN_DIRS ?? process.env.CLAUDE_CODE_PLUGIN_DIRS)
      ?.split(delimiter)
      .filter(Boolean) ?? []
  // Policy that refuses plugins for this account refuses the whole launch.
  if (!paths.includes(cached.pluginDir) && !claudeAccountRefusals.isRefused('local', account)) {
    paths.push(cached.pluginDir)
  }
  // Unset stays unset for a refused account with no plugins of its own.
  if (paths.length > 0 || env.CLAUDE_CODE_PLUGIN_DIRS !== undefined) {
    env.CLAUDE_CODE_PLUGIN_DIRS = paths.join(delimiter)
  }
  env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR = cached.pluginDir
  env.ORCA_CLAUDE_CONFIG_DIR = cached.configDir
}

/** The pane's guest account: its own guest CLAUDE_CONFIG_DIR, else the profile Orca selected, else the relay's default. */
export function applyWslClaudeRefusedConfigDirsEnv(
  env: Record<string, string>,
  view: { pluginDir: string; configDir: string; distro: string },
  opts: Pick<BuildPtyHostEnvOptions, 'claudeAccountSelection'>
): void {
  const host = `wsl:${view.distro}`
  const accountId = opts.claudeAccountSelection
    ? getSelectedClaudeAccountIdForTarget(opts.claudeAccountSelection, {
        runtime: 'wsl',
        wslDistro: view.distro
      })
    : null
  const guestHome = parseWslUncPath(getCachedWslHome(view.distro) ?? '')?.linuxPath
  const account = env.CLAUDE_CONFIG_DIR?.startsWith('/')
    ? { folder: env.CLAUDE_CONFIG_DIR, explicit: true }
    : accountId && guestHome
      ? { folder: wslClaudeProfile(guestHome, view.distro, accountId).profile.home, explicit: true }
      : { folder: view.configDir, explicit: false }
  applyClaudeRefusedConfigDirsEnv(env, host, account, view.pluginDir)
  // Like local panes, so a guest shell without Orca's claude wrapper (sh, dash) still loads the view.
  // Only a guest-form list is the pane's own; a host list names Windows folders.
  const own = env.CLAUDE_CODE_PLUGIN_DIRS?.startsWith('/')
    ? env.CLAUDE_CODE_PLUGIN_DIRS.split(':').filter((dir) => dir && dir !== view.pluginDir)
    : undefined
  if (!claudeAccountRefusals.isRefused(host, account)) {
    env.CLAUDE_CODE_PLUGIN_DIRS = [...(own ?? []), view.pluginDir].join(':')
  } else if (own?.length) {
    env.CLAUDE_CODE_PLUGIN_DIRS = own.join(':')
  } else if (own) {
    delete env.CLAUDE_CODE_PLUGIN_DIRS
  }
}

/** Names this host's refused accounts in the pane's path forms; the shell wrapper drops Orca's plugins for them. */
function applyClaudeRefusedConfigDirsEnv(
  env: Record<string, string>,
  host: ClaudeRefusalHost,
  account: ClaudeRefusalAccount,
  pluginDir: string
): void {
  claudeAccountRefusals.ensureProbed(host, account, pluginDir)
  const refused = claudeAccountRefusals.refusedFolders(host)
  // Windows folders are keyed lowercase; a pane may spell them with / or, in Git Bash, as /c/... .
  const forms =
    host === 'local' && process.platform === 'win32'
      ? refused.flatMap((dir) => {
          const slashed = dir.replaceAll('\\', '/')
          return [dir, slashed, slashed.replace(/^([a-z]):\/?/, '/$1/')]
        })
      : refused
  if (forms.length > 0) {
    env.ORCA_CLAUDE_REFUSED_CONFIG_DIRS = forms.join('\n')
  }
}
