import { createHmac } from 'node:crypto'
import {
  DSH_GATEWAY_KEY_ENV,
  dshGatewayInheritsShellKey,
  normalizeDshLocalGateway,
  readDshGatewayKey
} from '#shared/settings/dsh-local-gateway'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { mcpServerSetKeySecret } from '../mcp-servers/mcp-server-set-key-secret'
import { structuredAgentSettingsEnv } from '../runtime/agent-session/environment/structured-agent-launch-env'
import { cachedLoginShellVariable } from '../startup/shell-environment/login-shell-environment-cache'

type GatewayKeySettings = Pick<
  GlobalSettings,
  'agentDefaultEnv' | 'nativeChatInheritShellEnvironment' | 'nativeChatShellEnvironmentVariables'
>

/** Retain only the effective route and credential, not the process environment. */
export function dshGatewayCurrentCheck(
  { ORCA_DSH_GATEWAY: route, [DSH_GATEWAY_KEY_ENV]: key }: Readonly<Record<string, string>>,
  read: () => GatewayKeySettings & Pick<GlobalSettings, 'dshLocalGateway'>,
  inherited = process.env
): () => boolean {
  return () => {
    const settings = read()
    const gateway = normalizeDshLocalGateway(settings.dshLocalGateway)
    if (!gateway?.enabled) {
      return !route
    }
    return (
      route === JSON.stringify(gateway) && key === (currentDshGatewayKey(settings, inherited) ?? '')
    )
  }
}

export function gatewayKeyOverride(settings: GatewayKeySettings): string | undefined {
  return readDshGatewayKey(structuredAgentSettingsEnv('dsh', settings), {})
}

const GATEWAY_MARKER = ':dsh:'

/** The relay also records MCP tools, which can change independently of the gateway. */
export function dshGatewayChanged(note: string | undefined, toolsKey: string | undefined): boolean {
  const gateway = toolsKey?.split(GATEWAY_MARKER)[1]
  if (gateway === undefined) {
    return note?.includes(GATEWAY_MARKER) ?? false
  }
  return !note?.endsWith(`${GATEWAY_MARKER}${gateway}`)
}

/** A kept process reads its original patch. Keep both the route and the credential out of its note. */
export async function dshGatewayRelayKey(
  env: Readonly<Record<string, string>>,
  toolsKey = ''
): Promise<string> {
  const route = env.ORCA_DSH_GATEWAY
  const digest = createHmac('sha256', await mcpServerSetKeySecret())
    .update(JSON.stringify(['dsh-gateway', route, env[DSH_GATEWAY_KEY_ENV]]))
    .digest('hex')
    .slice(0, 32)
  return `${toolsKey}${GATEWAY_MARKER}${digest}`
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
