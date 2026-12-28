import {
  resolveTuiAgentLaunchEnv,
  type AgentLaunchProfileSettings
} from '../choices/tui-agent-launch-defaults'
import { agentPermissionHostPlatform, permissionEnvNameMatches } from './agent-permission-env'

/** Lets Claude Code run removals such as `rm` without a prompt in bypass mode. Any PermissionRequest hook turns it off. */
export const CLAUDE_PERMISSION_GUARD_SKIP_ENV = 'CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS'

/** The values Claude Code reads as on. */
export function skipsClaudePermissionGuard(
  env: Readonly<Record<string, string | undefined>> | null | undefined,
  platform: NodeJS.Platform | undefined = agentPermissionHostPlatform()
): boolean {
  return Object.entries(env ?? {}).some(
    ([name, value]) =>
      permissionEnvNameMatches(name, CLAUDE_PERMISSION_GUARD_SKIP_ENV, platform) &&
      /^(?:1|true|yes|on)$/i.test(value?.trim() ?? '')
  )
}

/** Whether Orca's own launch settings turn the variable on for any Claude agent. */
export function claudeLaunchSettingsSkipPermissionGuard(
  settings: AgentLaunchProfileSettings | null | undefined,
  platform: NodeJS.Platform | undefined = agentPermissionHostPlatform()
): boolean {
  return (['claude', 'claude-agent-teams'] as const).some((agent) =>
    skipsClaudePermissionGuard(resolveTuiAgentLaunchEnv(agent, settings, platform), platform)
  )
}
