import { resolveTuiAgentLaunchEnv } from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import { buildLaunchProxyEnv, type NetworkProxySettings } from '#shared/network/network-proxy'
import type { GlobalSettings } from '#shared/settings/global-settings-types'

export type AntigravityUsageProxySettings = NetworkProxySettings & {
  agentDefaultEnv?: GlobalSettings['agentDefaultEnv']
}

/** Proxy variables the Antigravity launch env gives `agy`, with both spellings of each key. */
export function resolveAntigravityAgentProxyEnv(
  settings: AntigravityUsageProxySettings | undefined,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  return buildLaunchProxyEnv(
    undefined,
    resolveTuiAgentLaunchEnv('antigravity', settings, platform),
    platform
  )
}
