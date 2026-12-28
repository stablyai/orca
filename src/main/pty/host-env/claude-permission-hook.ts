import { delimiter } from 'node:path'
import {
  CLAUDE_KEEP_PERMISSION_HOOK_ENV,
  CLAUDE_PERMISSION_GUARD_SKIP_ENV,
  CLAUDE_PERMISSION_HOOK_PLUGIN_DIR_ENV
} from '#shared/agent-hook-listener/providers/claude/claude-hook-plugin'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { resolveSetupAgentSequenceLaunchCommand } from '#shared/agent-launch/startup/setup-agent-sequencing'
import { isAgentFullAccessBlocked } from '#shared/agent-launch/permissions/agent-full-access-policy'
import { permissionEnvNameMatches } from '#shared/agent-launch/permissions/agent-permission-env'
import {
  claudeCommandBypass,
  skipsClaudePermissionGuard
} from '#shared/agent-launch/permissions/claude-permission-guard-skip'
import { claudeRefusesRootBypass } from '#shared/agent-launch/permissions/claude-root-bypass-launch'
import { isAgentExecutableToken } from '#shared/agent-launch/startup/agent-executable-args'
import {
  resolveStartupShell,
  tokenizeStartupCommand
} from '#shared/agent-launch/startup/tui-agent-startup-shell'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { readClaudePermissionHookPlugin } from '../../claude/hooks/claude-hook-plugin'
import {
  readClaudeSkipSettings,
  type ClaudeSkipSettings
} from '../../claude/hooks/claude-skip-settings'
import { resolveLoginShellEnvironment } from '../../shell-environment/login-shell-environment'

/** What decides whether a Claude launch loads Orca's approval hook as a plugin. */
export type ClaudePermissionHookLaunch = ClaudeSkipSettings & {
  /** The user's shell files turn the variable on, so a pane's shell will too. */
  shellSkipsGuard: boolean
}

type Launch = { launchAgent?: TuiAgent; launchCommand?: string; cwd?: string; isWsl?: boolean }

function runsClaude(
  { launchAgent, launchCommand }: Launch,
  env: Readonly<Record<string, string>>
): boolean {
  if (launchAgent !== undefined) {
    return launchAgent === 'claude' || launchAgent === 'claude-agent-teams'
  }
  // Agent Teams starts its teammates by path: `cd … && env … /path/to/claude --agent-id …`.
  const command = resolveSetupAgentSequenceLaunchCommand(env, launchCommand)
  const parsed = tokenizeStartupCommand(command ?? '', resolveStartupShell(process.platform))
  return parsed.ok && parsed.tokens.some((token) => isAgentExecutableToken(token, ['claude']))
}

/** Undefined for every launch that needs no change: not Claude, or no plugin to load. */
export async function readClaudePermissionHookLaunch(
  launch: Launch,
  env: Readonly<Record<string, string>>
): Promise<ClaudePermissionHookLaunch | undefined> {
  if (launch.isWsl || !runsClaude(launch, env)) {
    return undefined
  }
  const published = await readClaudePermissionHookPlugin(getAppEnvironment().getPath('userData'))
  if (published.length === 0) {
    return undefined
  }
  const settings = await readClaudeSkipSettings({ ...process.env, ...env }, launch.cwd)
  if (settings.held !== 'none' && settings.skipIsOff) {
    // The login shell has nothing to add.
    return { ...settings, shellSkipsGuard: false }
  }
  const shellEnv = await withTimeout(resolveLoginShellEnvironment(), 2_000, process.env)
  return {
    ...(await readClaudeSkipSettings({ ...shellEnv, ...env }, launch.cwd)),
    shellSkipsGuard: skipsClaudePermissionGuard(shellEnv)
  }
}

/** Claude honors the variable only in bypass mode, so any other launch loads the hook. */
export function applyClaudePermissionHookEnv(
  env: Record<string, string>,
  launch: ClaudePermissionHookLaunch | undefined,
  command: string | undefined,
  isRoot = process.getuid?.() === 0
): void {
  const pluginDir = env[CLAUDE_PERMISSION_HOOK_PLUGIN_DIR_ENV]
  if (!launch || !pluginDir) {
    return
  }
  if (!launch.skipIsOff) {
    const names = Object.keys(env).filter((name) =>
      permissionEnvNameMatches(name, CLAUDE_PERMISSION_GUARD_SKIP_ENV, process.platform)
    )
    // A value set for this launch wins over the user's shell files, `0` included.
    const skips =
      names.length > 0
        ? skipsClaudePermissionGuard(env)
        : launch.shellSkipsGuard || skipsClaudePermissionGuard(process.env)
    const shell = resolveStartupShell(process.platform)
    const refused =
      isAgentFullAccessBlocked() ||
      claudeRefusesRootBypass({ command, shell, isRoot, env: [env, process.env] })
    if (refused || (names.length > 0 && !skips)) {
      env[CLAUDE_KEEP_PERMISSION_HOOK_ENV] = '1'
      names.forEach((name) => delete env[name])
      // Emptied, not left out: the daemon adds back what the pane lacks.
      env[CLAUDE_PERMISSION_GUARD_SKIP_ENV] = ''
    } else if (skips && !launch.projectSkipIsOff) {
      const bypass = claudeCommandBypass(command ?? '', shell)
      if (
        bypass === 'yes' ||
        // The pane's claude function sees the real words and decides.
        bypass === 'unknown' ||
        (bypass === 'config' && launch.settingsBypass)
      ) {
        return
      }
    }
  }
  // A config folder without Orca's hooks gets them from the pane's claude function, this one included.
  if (launch.held === 'none') {
    return
  }
  // A launch by path never reaches that function.
  const paths =
    (env.CLAUDE_CODE_PLUGIN_DIRS ?? process.env.CLAUDE_CODE_PLUGIN_DIRS)
      ?.split(delimiter)
      .filter(Boolean) ?? []
  if (!paths.includes(pluginDir)) {
    env.CLAUDE_CODE_PLUGIN_DIRS = [...paths, pluginDir].join(delimiter)
  }
}
