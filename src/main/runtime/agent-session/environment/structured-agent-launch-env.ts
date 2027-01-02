import { withoutFullAccessEnv } from '../../../../shared/agent-launch/permissions/agent-full-access-args'
import { buildLaunchProxyEnv } from '../../../../shared/network/network-proxy'
import { launchSettingsAgent } from '#shared/agent-launch/cloud/cloud-chat-agent'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { resolveTuiAgentLaunchEnv } from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { expandHomeEnv } from '#shared/shell/command-resolution/node-cli-command-resolution'
import { overlayEnvironmentVariables } from '../../../../shared/shell/launch/environment-overlay'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

export type StructuredAgentLaunchEnvSettings = Pick<
  GlobalSettings,
  'agentDefaultEnv' | 'httpProxyUrl' | 'httpProxyBypassRules'
>

/** Keep pushed CODEX_HOME only on Codex's own overlay; other chats get it at spawn composition. */
export function scopeHostAccountLaunchEnv(
  agent: string,
  accountEnv: Readonly<Record<string, string>>
): Readonly<Record<string, string>> {
  if (launchSettingsAgent(agent) === 'codex' || !Object.hasOwn(accountEnv, 'CODEX_HOME')) {
    return accountEnv
  }
  const { CODEX_HOME: _omitted, ...scoped } = accountEnv
  return scoped
}

/** The settings overlay with the host's account overlay for `agent` on top: the configured proxy, as
 * terminals get it, under the agent's own env and account. */
export function structuredAgentLaunchEnv(
  chatAgent: string,
  settings: Partial<StructuredAgentLaunchEnvSettings>,
  accountEnv: Readonly<Record<string, string>>,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  const agent = launchSettingsAgent(chatAgent)
  const agentEnv = isTuiAgent(agent)
    ? expandHomeEnv(
        withoutFullAccessEnv(agent, resolveTuiAgentLaunchEnv(agent, settings), platform)
      )
    : {}
  const scopedAccountEnv = scopeHostAccountLaunchEnv(agent, accountEnv)
  const explicit = overlayEnvironmentVariables(
    overlayEnvironmentVariables({}, agentEnv, platform),
    scopedAccountEnv,
    platform
  )
  return { ...buildLaunchProxyEnv(settings, explicit, platform), ...explicit }
}

/** The same overlay for a launch that has no account binding yet. */
export function structuredAgentSettingsEnv(
  agent: string,
  settings: Partial<StructuredAgentLaunchEnvSettings>,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  return structuredAgentLaunchEnv(agent, settings, {}, platform)
}
