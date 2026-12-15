import { buildConfiguredProxyEnv } from '../../../../shared/network/network-proxy'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { resolveTuiAgentLaunchEnv } from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { overlayEnvironmentVariables } from '../../../../shared/shell/launch/environment-overlay'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

const CLAUDE_ACCOUNT_ENV_KEYS = [
  'CLAUDE_CONFIG_DIR',
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV
] as const

export type StructuredAgentLaunchEnvSettings = Pick<
  GlobalSettings,
  'agentDefaultEnv' | 'httpProxyUrl' | 'httpProxyBypassRules'
>

/** The configured proxy minus every spelling of a variable an override sets; proxy readers prefer
 * the lowercase name, so a leftover alias would mask the user's own value on any platform. */
function configuredProxyEnvUnder(
  settings: Partial<StructuredAgentLaunchEnvSettings>,
  overrides: readonly Readonly<Record<string, string>>[]
): Record<string, string> {
  const overridden = new Set(
    overrides.flatMap((env) => Object.keys(env).map((key) => key.toUpperCase()))
  )
  return Object.fromEntries(
    Object.entries(buildConfiguredProxyEnv(settings)).filter(
      ([key]) => !overridden.has(key.toUpperCase())
    )
  )
}

/** Keep pushed Claude/Codex account env only on their own agent's overlay; other chats get it at spawn composition. */
export function scopeHostAccountLaunchEnv(
  agent: string,
  accountEnv: Readonly<Record<string, string>>
): Readonly<Record<string, string>> {
  const scopedCodex = agent !== 'codex' && Object.hasOwn(accountEnv, 'CODEX_HOME')
  const scopedClaude =
    agent !== 'claude' && CLAUDE_ACCOUNT_ENV_KEYS.some((key) => Object.hasOwn(accountEnv, key))
  if (!scopedCodex && !scopedClaude) {
    return accountEnv
  }
  const scoped = { ...accountEnv }
  if (scopedCodex) {
    delete scoped.CODEX_HOME
  }
  if (scopedClaude) {
    for (const key of CLAUDE_ACCOUNT_ENV_KEYS) {
      delete scoped[key]
    }
  }
  return scoped
}

/** The settings overlay with the host's account overlay for `agent` on top: the configured proxy, as
 * terminals get it, under the agent's own env and account. */
export function structuredAgentLaunchEnv(
  agent: string,
  settings: Partial<StructuredAgentLaunchEnvSettings>,
  accountEnv: Readonly<Record<string, string>>,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  const agentEnv = isTuiAgent(agent) ? resolveTuiAgentLaunchEnv(agent, settings) : {}
  const scopedAccountEnv = scopeHostAccountLaunchEnv(agent, accountEnv)
  return overlayEnvironmentVariables(
    overlayEnvironmentVariables(
      configuredProxyEnvUnder(settings, [agentEnv, scopedAccountEnv]),
      agentEnv,
      platform
    ),
    scopedAccountEnv,
    platform
  )
}

/** The same overlay for a launch that has no account binding yet. */
export function structuredAgentSettingsEnv(
  agent: string,
  settings: Partial<StructuredAgentLaunchEnvSettings>,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  return structuredAgentLaunchEnv(agent, settings, {}, platform)
}
