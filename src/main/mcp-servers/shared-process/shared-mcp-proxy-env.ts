import { createHash } from 'node:crypto'
import {
  hostShellEnvironment,
  structuredAgentBaseEnvironment
} from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import { overlayEnvironmentVariables } from '../../../shared/shell/launch/environment-overlay'
import {
  PROXY_ENVIRONMENT_KEYS,
  type NetworkProxySettings
} from '../../../shared/network/network-proxy'
import {
  dropProxyEnvOverriddenBy,
  withSettingsProxyEnv
} from '../../network/configured-proxy-child-env'
import type { McpCommandServer } from '../mcp-shared-process-servers'

/** The proxy variables the child receives: same inherited base and server overrides as launch. */
async function effectiveProxyEnv(
  server: McpCommandServer,
  settings: NetworkProxySettings | null
): Promise<Record<string, string | undefined>> {
  const base = structuredAgentBaseEnvironment({
    shellEnv: await hostShellEnvironment(),
    policy: { inheritAll: true, names: [] }
  })
  const withSettings = withSettingsProxyEnv(base, settings) ?? base
  const serverEnv = server.env ?? {}
  dropProxyEnvOverriddenBy(withSettings, serverEnv, process.platform)
  const resolved = overlayEnvironmentVariables(withSettings, serverEnv, process.platform)
  return Object.fromEntries(
    Object.entries(resolved).filter(
      ([key, value]) => value !== undefined && PROXY_ENVIRONMENT_KEYS.includes(key)
    )
  )
}

/** Restart only when the child's effective proxy environment changes. */
export async function mcpProxyFingerprint(
  server: McpCommandServer,
  settings: NetworkProxySettings | null
): Promise<string> {
  const proxy = await effectiveProxyEnv(server, settings)
  return createHash('sha256')
    .update(JSON.stringify([server.command, server.args, server.env ?? {}, proxy]))
    .digest('hex')
}
