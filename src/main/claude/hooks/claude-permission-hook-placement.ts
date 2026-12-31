import type { AgentLaunchProfileSettings } from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import {
  claudeLaunchSettingsSkipPermissionGuard,
  skipsClaudePermissionGuard
} from '#shared/agent-launch/permissions/claude-permission-guard-skip'
import { captureLoginShellEnvironment } from '../../shell-environment/login-shell-environment'

/** Whether this host turns on CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS, which Orca's PermissionRequest
 *  hook would turn off. A Claude that has the variable then goes without that hook. */
export async function hostSkipsClaudePermissionGuard(
  settings: AgentLaunchProfileSettings | null | undefined
): Promise<boolean> {
  return (
    claudeLaunchSettingsSkipPermissionGuard(settings) ||
    skipsClaudePermissionGuard(process.env) ||
    skipsClaudePermissionGuard((await captureLoginShellEnvironment()).env)
  )
}
