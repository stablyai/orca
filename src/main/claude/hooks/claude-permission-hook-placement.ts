import { readFile } from 'node:fs/promises'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { AgentLaunchProfileSettings } from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import {
  claudeLaunchSettingsSkipPermissionGuard,
  skipsClaudePermissionGuard
} from '#shared/agent-launch/permissions/claude-permission-guard-skip'
import { parseHooksJsonText } from '../../agent-hooks/installation/configuration/hooks-json-read'
import { captureLoginShellEnvironment } from '../../shell-environment/login-shell-environment'
import { isClaudeSideloadingRefused } from '../configuration/claude-sideload-policy'
import { readClaudePermissionHookPlugin } from './claude-hook-plugin'
import { claudeHooksHeldBy } from './claude-permission-hook-rows'
import { getConfigPath } from './hook-settings'

/** Whether Claude sessions on this host may use CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS, so Orca's
 *  PermissionRequest hook moves to the plugin every other launch loads. False when managed settings refuse plugins. */
export async function hostSkipsClaudePermissionGuard(
  settings: AgentLaunchProfileSettings | null | undefined
): Promise<boolean> {
  return (await isSkipRequested(settings)) && !(await isClaudeSideloadingRefused())
}

/** Whether an account's settings may drop the hook too: only after the user's own did, with the plugin published. */
export async function profileDropsClaudePermissionHook(configDir: string): Promise<boolean> {
  return (await isClaudePermissionHookMoved()) && !(await isClaudeSideloadingRefused({ configDir }))
}

async function isClaudePermissionHookMoved(): Promise<boolean> {
  const [plugin, settings] = await Promise.all([
    readClaudePermissionHookPlugin(getAppEnvironment().getPath('userData')),
    readFile(getConfigPath(), 'utf8').then(parseHooksJsonText, () => null)
  ])
  return plugin.length > 0 && settings !== null && claudeHooksHeldBy(settings) === 'moved'
}

async function isSkipRequested(
  settings: AgentLaunchProfileSettings | null | undefined
): Promise<boolean> {
  if (
    claudeLaunchSettingsSkipPermissionGuard(settings) ||
    skipsClaudePermissionGuard(process.env)
  ) {
    return true
  }
  const shell = await captureLoginShellEnvironment()
  return (
    skipsClaudePermissionGuard(shell.env) ||
    // Neither a failed capture nor missing settings proves the user turned it off.
    ((shell.status === 'fallback' || !settings) && (await isClaudePermissionHookMoved()))
  )
}
