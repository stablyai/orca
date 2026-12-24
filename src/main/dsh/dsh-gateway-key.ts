import {
  DSH_GATEWAY_KEY_ENV,
  dshGatewayInheritsShellKey,
  readDshGatewayKey
} from '#shared/settings/dsh-local-gateway'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { structuredAgentSettingsEnv } from '../runtime/agent-session/environment/structured-agent-launch-env'
import { cachedLoginShellVariable } from '../startup/shell-environment/login-shell-environment-cache'

type GatewayKeySettings = Pick<
  GlobalSettings,
  'agentDefaultEnv' | 'nativeChatInheritShellEnvironment' | 'nativeChatShellEnvironmentVariables'
>

export function gatewayKeyOverride(settings: GatewayKeySettings): string | undefined {
  return readDshGatewayKey(structuredAgentSettingsEnv('dsh', settings), {})
}

/** Compare the prepared key at dispatch without starting another shell capture. */
export function currentDshGatewayKey(
  settings: GatewayKeySettings,
  inherited: NodeJS.ProcessEnv
): string | undefined {
  const override = gatewayKeyOverride(settings)
  if (override !== undefined) {
    return override
  }
  const shellKey = dshGatewayInheritsShellKey(settings, process.platform)
    ? cachedLoginShellVariable(DSH_GATEWAY_KEY_ENV)
    : undefined
  return (shellKey ?? readEnvironmentVariable(inherited, DSH_GATEWAY_KEY_ENV))?.trim()
}
