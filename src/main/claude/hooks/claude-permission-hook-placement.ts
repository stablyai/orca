import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { AgentLaunchProfileSettings } from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import {
  claudeLaunchSettingsSkipPermissionGuard,
  skipsClaudePermissionGuard
} from '#shared/agent-launch/permissions/claude-permission-guard-skip'
import { captureLoginShellEnvironment } from '../../shell-environment/login-shell-environment'
import { isClaudeSideloadingRefused } from '../configuration/claude-sideload-policy'
import { claudePermissionHookMoves } from './claude-hook-plugin'

/** Whether Claude sessions on this host may use CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS, so Orca's
 *  PermissionRequest hook moves to the plugin every other launch loads. False when managed settings refuse plugins. */
export async function hostSkipsClaudePermissionGuard(
  settings: AgentLaunchProfileSettings | null | undefined
): Promise<boolean> {
  return (await isSkipRequested(settings)) && !(await isClaudeSideloadingRefused())
}

/** Whether an account's settings may drop the hook too. The user's own may have to keep theirs, beside another
 *  app's or under a deny rule, which says nothing about the account's. */
export async function profileDropsClaudePermissionHook(configDir: string): Promise<boolean> {
  return (
    (await claudePermissionHookMoves(getAppEnvironment().getPath('userData'))) &&
    !(await isClaudeSideloadingRefused({ configDir }))
  )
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
    ((shell.status === 'fallback' || !settings) &&
      (await claudePermissionHookMoves(getAppEnvironment().getPath('userData'))))
  )
}
