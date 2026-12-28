import type { AgentLaunchProfileSettings } from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import {
  claudeLaunchSettingsSkipPermissionGuard,
  skipsClaudePermissionGuard
} from '#shared/agent-launch/permissions/claude-permission-guard-skip'
import { captureLoginShellEnvironment } from '../../shell-environment/login-shell-environment'
import { claudeHasPermissionGuardSkip } from '../cli-capabilities/claude-hook-event-versions'

/** Whether Claude here uses CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS, which Orca's PermissionRequest hook
 *  would turn off. Orca then goes without that hook and reads waits from Claude's terminal reports. */
export async function hostSkipsClaudePermissionGuard(
  settings: AgentLaunchProfileSettings | null | undefined,
  claudeVersion: string | null | undefined
): Promise<boolean> {
  return (
    claudeHasPermissionGuardSkip(claudeVersion) &&
    (claudeLaunchSettingsSkipPermissionGuard(settings) ||
      skipsClaudePermissionGuard(process.env) ||
      skipsClaudePermissionGuard((await captureLoginShellEnvironment()).env))
  )
}
