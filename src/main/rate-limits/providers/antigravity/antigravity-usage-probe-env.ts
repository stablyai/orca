import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import { scrubProxyCredentialsFromText } from '../../../../shared/agent-accounts/antigravity/antigravity-account-proxy'
import { applyAntigravityAccountProxyEnv } from '../../../antigravity/antigravity-account-proxy-env'
import { ANTIGRAVITY_ISOLATED_SSH_CONNECTION } from '../../../antigravity/antigravity-isolated-profile'
import type { AntigravityIsolatedProbeAccount } from '../../../antigravity/native-account-usage-reading'
import {
  DEFAULT_SYSTEM_PROXY_RESOLVE_TIMEOUT_MS,
  resolveConfiguredOrSystemProxyEnv
} from '../../../network/system-proxy-child-env'
import { ANTIGRAVITY_USAGE_PROXY_PROBE_URLS } from './antigravity-usage-command'
import {
  ANTIGRAVITY_CONFLICTING_SYSTEM_PROXY_REASON,
  ANTIGRAVITY_UNSUPPORTED_SYSTEM_PROXY_REASON
} from './antigravity-usage-error'

export async function resolveAntigravityProbeAttemptEnvs({
  env,
  isolated,
  networkProxySettings,
  platform,
  signal,
  timeoutMs
}: {
  env: NodeJS.ProcessEnv
  isolated: AntigravityIsolatedProbeAccount | null | undefined
  networkProxySettings?: NetworkProxySettings
  platform: NodeJS.Platform
  signal?: AbortSignal
  timeoutMs: number
}): Promise<
  { kind: 'ok'; attempts: NodeJS.ProcessEnv[] } | { kind: 'error'; proxyError?: string }
> {
  if (isolated?.proxy) {
    if (isolated.proxy.kind === 'invalid') {
      return { kind: 'error', proxyError: isolated.proxy.message }
    }
    try {
      const proxied = applyAntigravityAccountProxyEnv(env, [], isolated.proxy, platform)
      // Strict Fail-Closed: zero fallbackEnvs, never fall back to global/OS/direct egress.
      return { kind: 'ok', attempts: [proxied.env] }
    } catch (error) {
      return {
        kind: 'error',
        proxyError: scrubProxyCredentialsFromText(
          error instanceof Error ? error.message : String(error)
        )
      }
    }
  }
  const resolveTimeoutMs = Math.min(DEFAULT_SYSTEM_PROXY_RESOLVE_TIMEOUT_MS, Math.max(0, timeoutMs))
  const resolved = await resolveConfiguredOrSystemProxyEnv(env, {
    settings: networkProxySettings,
    targetUrls: ANTIGRAVITY_USAGE_PROXY_PROBE_URLS,
    platform,
    signal,
    resolveTimeoutMs
  })
  if (signal?.aborted) {
    return { kind: 'error' }
  }
  if (resolved.source === 'unsupported-system-proxy') {
    return { kind: 'error', proxyError: ANTIGRAVITY_UNSUPPORTED_SYSTEM_PROXY_REASON }
  }
  if (resolved.source === 'conflicting-system-proxy') {
    return { kind: 'error', proxyError: ANTIGRAVITY_CONFLICTING_SYSTEM_PROXY_REASON }
  }
  return { kind: 'ok', attempts: [resolved.env ?? env, ...resolved.fallbackEnvs] }
}

/** Builds an isolated `/usage` probe env pointed at `usageHomePath` with file-storage flags. */
export function buildIsolatedUsageProbeEnv(
  baseEnv: NodeJS.ProcessEnv,
  usageHomePath: string,
  platform: NodeJS.Platform
): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...baseEnv }
  if (platform === 'win32') {
    for (const key of Object.keys(next)) {
      const upper = key.toUpperCase()
      if (upper === 'USERPROFILE' || upper === 'HOME') {
        delete next[key]
      }
    }
    next.USERPROFILE = usageHomePath
  } else {
    next.HOME = usageHomePath
  }
  next.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = '1'
  next.AGY_ACP_FORCE_FILE_STORAGE = '1'
  next.SSH_CONNECTION = ANTIGRAVITY_ISOLATED_SSH_CONNECTION
  next.AGY_CLI_DISABLE_AUTO_UPDATE = 'true'
  return next
}
