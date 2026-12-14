import type { Session } from 'electron'
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import {
  firstNonEmptyEnv,
  normalizeNoProxyRules,
  normalizeProxyBypassRules,
  normalizeProxyUrl,
  type NetworkProxySettings
} from '../../shared/network/network-proxy'
import { matchesProxyBypassRules } from '../../shared/network/proxy-bypass-rules'
import {
  resolveEnvProxyForUrl,
  unbracketHost
} from '../../shared/network/websocket/env-proxy-websocket-agent'
import { readNetworkProxySettings } from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import { getMainHttpClient } from '../network/http-client'
import {
  isProxySessionApplicationReady,
  isProxySessionPinnedOverride,
  proxySessionPolicyGeneration
} from '../network/proxy-settings'
import {
  coalescedProxySessionReadiness,
  coalescedResolveProxy
} from '../network/system-proxy-lookup-cache'
import { parseSystemProxyRule } from '../network/system-proxy-pac-rules'

/**
 * How one preview hop leaves this machine:
 * - `direct`: connect locally through `guardedLookup`
 * - `proxy`: send via `mainSessionFetch`, or via `fetchThroughProxy` for each entry in `proxies`
 *   (falling back to guarded `direct` on transport failure only when `directFallback` is true)
 * - `none`: fail closed and skip the preview because no route can enforce the active proxy policy
 */
export type LinkPreviewRoute =
  | { kind: 'direct' }
  | {
      kind: 'proxy'
      proxies?: readonly string[]
      directFallback?: boolean
      /** Binds a default-session proxied dispatch to the policy generation that admitted it. */
      sessionGuard?: { session: Session; generation: unknown }
    }
  | { kind: 'none' }

const ENV_PROXY_KEYS: Readonly<Record<string, readonly string[]>> = {
  'http:': ['http_proxy', 'HTTP_PROXY', 'all_proxy', 'ALL_PROXY'],
  'https:': ['https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY']
}
const RULE_SCHEME_PREFIX = /^([a-z][a-z0-9+.-]*):\/\//i

function urlPort(url: URL): number {
  return url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80
}

function isSupportedNodeProxyUrl(raw: string): boolean {
  const proxyUrl = new URL(raw)
  if (proxyUrl.protocol !== 'http:' && proxyUrl.protocol !== 'https:') {
    return false
  }
  const port = urlPort(proxyUrl)
  return Number.isInteger(port) && port >= 1 && port <= 65535
}

function matchesChromiumBypassRules(url: URL, rawRules: string | null | undefined): boolean {
  const normalized = normalizeProxyBypassRules(rawRules)
  if (!normalized) {
    return false
  }
  const scheme = url.protocol.slice(0, -1).toLowerCase()
  // Strip matching scheme prefixes after filtering so `http://host` matches any port on http, like Chromium.
  const applicable = normalized
    .split(';')
    .flatMap((rule) => {
      const match = RULE_SCHEME_PREFIX.exec(rule)
      if (!match) {
        return [rule]
      }
      return match[1]!.toLowerCase() === scheme ? [rule.slice(match[0].length)] : []
    })
    .filter(Boolean)
    .join(';')
  if (!applicable) {
    return false
  }
  return matchesProxyBypassRules(
    { host: unbracketHost(url.hostname), port: urlPort(url) },
    applicable,
    'chromium'
  )
}

export async function linkPreviewRoute(url: URL, signal: AbortSignal): Promise<LinkPreviewRoute> {
  if (signal.aborted) {
    return { kind: 'none' }
  }
  const client = getMainHttpClient()
  let proxySession: Session | null
  try {
    proxySession = client.proxySession()
  } catch {
    // Desktop defaultSession throws until Electron app readiness.
    return { kind: 'none' }
  }
  if (!proxySession) {
    const configured = configuredProxyRoute(url, readNetworkProxySettings())
    if (configured) {
      return configured.kind === 'proxy' && !client.fetchThroughProxy
        ? { kind: 'none' }
        : configured
    }
    return { kind: envProxyRoute(url) }
  }
  try {
    const readiness = coalescedProxySessionReadiness(proxySession)
    if (
      readiness !== true &&
      !(await waitForPromiseWithSignal(Promise.resolve(readiness), signal))
    ) {
      return { kind: 'none' }
    }
    if (!isProxySessionApplicationReady(proxySession)) {
      return { kind: 'none' }
    }
    const generation = proxySessionPolicyGeneration(proxySession)
    const pacResult = await waitForPromiseWithSignal(
      coalescedResolveProxy(proxySession, url.href),
      signal
    )
    // A policy that started applying during lookup may answer for the superseded rules.
    if (
      generation !== proxySessionPolicyGeneration(proxySession) ||
      !isProxySessionApplicationReady(proxySession)
    ) {
      return { kind: 'none' }
    }
    const route = routeForProxyRule(pacResult, {
      pinSystemProxies: !isProxySessionPinnedOverride(proxySession)
    })
    if (route.kind === 'proxy') {
      if (route.proxies) {
        return client.fetchThroughProxy ? route : { kind: 'none' }
      }
      return { ...route, sessionGuard: { session: proxySession, generation } }
    }
    return route
  } catch {
    return { kind: 'none' }
  }
}

/** Chromium PAC answer for one URL: leading DIRECT goes locally; PROXY; DIRECT isolates proxies so fallback stays guarded. */
export function routeForProxyRule(
  pacResult: string,
  options: { pinSystemProxies?: boolean } = {}
): LinkPreviewRoute {
  const firstEntry = pacResult
    .split(';')
    .map((entry) => entry.trim())
    .find(Boolean)
  if (!firstEntry) {
    return { kind: 'none' }
  }
  if (firstEntry.toUpperCase() === 'DIRECT') {
    return { kind: 'direct' }
  }
  const rule = parseSystemProxyRule(pacResult)
  if (rule.hasDirectFallback) {
    // Never let Chromium silently fall back from an unreachable PAC proxy to an unguarded direct connection.
    return !rule.hasUnsupportedProxy && rule.proxies.length > 0
      ? { kind: 'proxy', proxies: rule.proxies, directFallback: true }
      : { kind: 'none' }
  }
  if (options.pinSystemProxies) {
    // Pin resolved OS PAC proxies so Chromium cannot re-evaluate PAC to DIRECT on dispatch;
    // fail closed on unpinnable system PAC directives instead of dispatching unpinned.
    return !rule.hasUnsupportedProxy && rule.proxies.length > 0
      ? { kind: 'proxy', proxies: rule.proxies }
      : { kind: 'none' }
  }
  return rule.proxies.length > 0 || rule.hasUnsupportedProxy ? { kind: 'proxy' } : { kind: 'none' }
}

/** Route for app-configured proxy settings on a headless/backend host without an Electron session. */
export function configuredProxyRoute(
  url: URL,
  settings: NetworkProxySettings | null | undefined
): LinkPreviewRoute | null {
  if (!settings?.httpProxyUrl?.trim()) {
    return null
  }
  const normalized = normalizeProxyUrl(settings.httpProxyUrl)
  if (!normalized.ok || !normalized.value) {
    return { kind: 'none' }
  }
  if (matchesChromiumBypassRules(url, settings.httpProxyBypassRules)) {
    return { kind: 'direct' }
  }
  if (!isSupportedNodeProxyUrl(normalized.value)) {
    return { kind: 'none' }
  }
  // Bypass rules are already evaluated above with Chromium semantics; omit them so Node's NO_PROXY never widens an exact host rule.
  return { kind: 'proxy', proxies: [normalized.value] }
}

/** Route from proxy environment variables when no Electron session or configured proxy applies. */
export function envProxyRoute(
  url: URL,
  env: Record<string, string | undefined> = process.env
): 'direct' | 'proxy' | 'none' {
  if (resolveEnvProxyForUrl(url, env)) {
    return 'proxy'
  }
  const keys = ENV_PROXY_KEYS[url.protocol] ?? []
  if (!firstNonEmptyEnv(env, keys)) {
    return 'direct'
  }
  const bypassRules = normalizeNoProxyRules(env.no_proxy?.trim() || env.NO_PROXY?.trim() || '')
  if (
    bypassRules &&
    matchesProxyBypassRules(
      { host: unbracketHost(url.hostname), port: urlPort(url) },
      bypassRules,
      'no-proxy'
    )
  ) {
    return 'direct'
  }
  return 'none'
}
