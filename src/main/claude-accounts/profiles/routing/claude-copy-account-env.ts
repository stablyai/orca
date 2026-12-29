import {
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '#shared/agent-accounts/claude/claude-profile-routing'
import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '#shared/shell/launch/environment-overlay'
import type { SleepingAgentLaunchConfig } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { ClaudeRuntimeAuthPreparation } from '../../runtime-auth/runtime-auth-types'
import type { ClaudeAccountSelectionTarget } from '../../selection/runtime-selection'
import { withClaudeProfileTerminalEnv } from './claude-profile-installed-router'

/** Only explicit copy settings opt out. A host overlay can itself contain the managed folder. */
export function claudeCopyAccountEnv(
  configured: Readonly<Record<string, string>> | undefined,
  env: Record<string, string> | undefined
): Record<string, string> | undefined {
  if (!configured) {
    return undefined
  }
  const dir = readEnvironmentVariable(configured, 'CLAUDE_CONFIG_DIR')?.trim()
  const token = readEnvironmentVariable(configured, 'CLAUDE_CODE_OAUTH_TOKEN')
  if (!dir && !token?.trim()) {
    return undefined
  }
  // The shell function re-reads the pointer and removes OAuth even after a host has prepared the PTY.
  const own = overlayEnvironmentVariables(
    env ?? {},
    {
      ...(dir ? { CLAUDE_CONFIG_DIR: dir } : {}),
      ...(token?.trim() ? { CLAUDE_CODE_OAUTH_TOKEN: token } : {})
    },
    process.platform
  )
  for (const key of Object.keys(own)) {
    const name = process.platform === 'win32' ? key.toUpperCase() : key
    if (
      name === CLAUDE_PROFILE_POINTER_ENV ||
      name === CLAUDE_INJECTED_CONFIG_DIR_ENV ||
      name === CLAUDE_USER_CONFIG_DIR_ENV ||
      (!dir && name === 'CLAUDE_CONFIG_DIR')
    ) {
      delete own[key]
    }
  }
  return own
}

export async function prepareClaudeTerminalAccount(
  args: { env?: Record<string, string>; launchConfig?: SleepingAgentLaunchConfig },
  target: ClaudeAccountSelectionTarget,
  prepare?: (target: ClaudeAccountSelectionTarget) => Promise<ClaudeRuntimeAuthPreparation>
): Promise<ClaudeRuntimeAuthPreparation | null> {
  const config = args.launchConfig
  const own =
    config?.agentCopy?.startsWith('claude.') && claudeCopyAccountEnv(config.agentEnv, args.env)
  if (own) {
    args.env = own
    return null
  }
  args.env = withClaudeProfileTerminalEnv(args.env, target)
  return prepare ? await prepare(target) : null
}
