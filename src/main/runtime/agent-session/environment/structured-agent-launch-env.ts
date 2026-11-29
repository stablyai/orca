import { buildConfiguredProxyEnv } from '../../../../shared/network/network-proxy'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { resolveTuiAgentLaunchEnv } from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { overlayEnvironmentVariables } from '../../../../shared/shell/launch/environment-overlay'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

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

/** The settings overlay with the host's account overlay for `agent` on top: the configured proxy, as
 * terminals get it, under the agent's own env and account. `profileDefaultEnv` sits under all of
 * that (lowest priority) — a sensible zero-config default (e.g. an Orca-profile-derived CLI profile
 * name) that the agent's own built-in env or the user's explicit `agentDefaultEnv` override wins over. */
export function structuredAgentLaunchEnv(
  agent: string,
  settings: Partial<StructuredAgentLaunchEnvSettings>,
  accountEnv: Readonly<Record<string, string>>,
  platform: NodeJS.Platform = process.platform,
  profileDefaultEnv: Readonly<Record<string, string>> = {}
): Record<string, string> {
  const agentEnv = isTuiAgent(agent) ? resolveTuiAgentLaunchEnv(agent, settings) : {}
  const base = overlayEnvironmentVariables(
    configuredProxyEnvUnder(settings, [agentEnv, accountEnv]),
    profileDefaultEnv,
    platform
  )
  return overlayEnvironmentVariables(
    overlayEnvironmentVariables(base, agentEnv, platform),
    accountEnv,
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
