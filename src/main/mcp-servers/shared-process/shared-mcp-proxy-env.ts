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

/** One login-shell snapshot, shared by a child's fingerprint and its launch environment. */
export function mcpBaseEnvironment(): Promise<Record<string, string>> {
  return hostShellEnvironment().then((shellEnv) =>
    structuredAgentBaseEnvironment({
      shellEnv,
      policy: { inheritAll: true, names: [] }
    })
  )
}

/** Windows reads env names case-insensitively, so its fingerprint keeps one canonical spelling. */
function proxyEntries(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): [string, string][] {
  const canonical = (key: string): string => (platform === 'win32' ? key.toUpperCase() : key)
  const wanted = new Set(PROXY_ENVIRONMENT_KEYS.map(canonical))
  const entries = new Map<string, string>()
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && wanted.has(canonical(key))) {
      entries.set(canonical(key), value)
    }
  }
  return [...entries].sort(([left], [right]) => left.localeCompare(right))
}

/** The proxy variables the child receives: same inherited base and server overrides as launch. */
function effectiveProxyEnv(
  server: McpCommandServer,
  settings: NetworkProxySettings | null,
  baseEnv: Readonly<Record<string, string>>,
  platform: NodeJS.Platform
): Record<string, string> {
  // Why clone: withSettingsProxyEnv returns its input when no Settings proxy is set,
  // and dropProxyEnvOverriddenBy deletes keys in place.
  const withSettings = withSettingsProxyEnv({ ...baseEnv }, settings, platform) ?? { ...baseEnv }
  const serverEnv = server.env ?? {}
  dropProxyEnvOverriddenBy(withSettings, serverEnv, platform)
  const resolved = overlayEnvironmentVariables(withSettings, serverEnv, platform)
  return Object.fromEntries(proxyEntries(resolved, platform))
}

/** Restart only when the child's effective proxy environment changes. */
export function mcpProxyFingerprint(
  server: McpCommandServer,
  settings: NetworkProxySettings | null,
  baseEnv: Readonly<Record<string, string>>,
  platform: NodeJS.Platform = process.platform
): string {
  const proxy = effectiveProxyEnv(server, settings, baseEnv, platform)
  return createHash('sha256')
    .update(JSON.stringify([server.command, server.args, server.env ?? {}, proxy]))
    .digest('hex')
}
