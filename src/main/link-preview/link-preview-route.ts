import type { Session } from 'electron'
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import { resolveEnvProxyForUrl } from '../../shared/network/websocket/env-proxy-websocket-agent'
import { getMainHttpClient } from '../network/http-client'
import {
  coalescedProxySessionReadiness,
  coalescedResolveProxy
} from '../network/system-proxy-lookup-cache'
import { proxySessionPolicyGeneration } from '../network/proxy-settings'
import { parseSystemProxyRule } from '../network/system-proxy-pac-rules'

/**
 * How one preview request leaves this machine. `direct` connects here, so the address guard sees the
 * peer; `proxy` goes through the app's HTTP client, which follows the proxy setting, the OS proxy
 * and PAC; `none` skips the preview, because no route is known that keeps the user's proxy.
 */
export type LinkPreviewRoute = 'direct' | 'proxy' | 'none'

// The keys Node's env proxy fetch reads for each target scheme; ALL_PROXY covers both.
const ENV_PROXY_KEYS: Readonly<Record<string, readonly string[]>> = {
  'http:': ['http_proxy', 'HTTP_PROXY', 'all_proxy', 'ALL_PROXY'],
  'https:': ['https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY']
}

export async function linkPreviewRoute(url: URL, signal: AbortSignal): Promise<LinkPreviewRoute> {
  let proxySession: Session | null
  try {
    proxySession = getMainHttpClient().proxySession()
  } catch {
    // The desktop's default session throws until the app is ready.
    return 'none'
  }
  if (!proxySession) {
    return envProxyRoute(url)
  }
  try {
    // Until the newest proxy policy applies, the route it gives is unknown.
    const readiness = coalescedProxySessionReadiness(proxySession)
    if (
      readiness !== true &&
      !(await waitForPromiseWithSignal(Promise.resolve(readiness), signal))
    ) {
      return 'none'
    }
    const generation = proxySessionPolicyGeneration(proxySession)
    const pacResult = await waitForPromiseWithSignal(
      coalescedResolveProxy(proxySession, url.href),
      signal
    )
    // A policy that started applying during the lookup can answer for the rules it replaces, and a
    // stale DIRECT would bypass the new proxy.
    if (generation !== proxySessionPolicyGeneration(proxySession)) {
      return 'none'
    }
    return routeForProxyRule(pacResult)
  } catch {
    return 'none'
  }
}

/** Chromium's PAC answer for one URL: only a leading DIRECT connects here (bypass rules included). */
export function routeForProxyRule(pacResult: string): LinkPreviewRoute {
  const rule = parseSystemProxyRule(pacResult)
  if (rule.directFirst) {
    return 'direct'
  }
  return rule.proxies.length > 0 || rule.hasUnsupportedProxy ? 'proxy' : 'none'
}

/** Without a Chromium session the client is Node's fetch, which tunnels HTTP(S) proxies only. */
export function envProxyRoute(
  url: URL,
  env: Record<string, string | undefined> = process.env
): LinkPreviewRoute {
  if (resolveEnvProxyForUrl(url, env)) {
    return 'proxy'
  }
  const keys = ENV_PROXY_KEYS[url.protocol] ?? []
  if (!keys.some((key) => env[key]?.trim())) {
    return 'direct'
  }
  // A proxy is set for this scheme but did not answer: NO_PROXY bypasses it, or Node can't use it (SOCKS).
  const withoutBypass = { ...env, no_proxy: undefined, NO_PROXY: undefined }
  return resolveEnvProxyForUrl(url, withoutBypass) ? 'direct' : 'none'
}
