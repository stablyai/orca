import { resolveTuiAgentLaunchEnv } from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import { buildLaunchProxyEnv, type NetworkProxySettings } from '#shared/network/network-proxy'
import type { GlobalSettings } from '#shared/settings/global-settings-types'

export type AntigravityUsageProxySettings = NetworkProxySettings & {
  agentDefaultEnv?: GlobalSettings['agentDefaultEnv']
}

/** The proxy env agentDefaultEnv.antigravity gives an Antigravity launch, for usage probes. */
export function antigravityAgentProxyEnv(
  settings: AntigravityUsageProxySettings | undefined,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  const agentEnv = resolveTuiAgentLaunchEnv('antigravity', settings, platform)
  return buildLaunchProxyEnv(undefined, agentEnv, platform)
}
