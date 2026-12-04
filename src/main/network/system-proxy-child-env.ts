import { sharedPromiseSettlementWaiters } from '../../shared/concurrency/promise-settlement-waiters'
import { normalizeProxyUrl, type NetworkProxySettings } from '../../shared/network/network-proxy'
import { readNetworkProxySettings } from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import {
  applyProxyEnvToChild,
  GO_NET_HTTP_UNSUPPORTED_PROXY_PROTOCOLS,
  hasAnyInheritedProxyEnv,
  hasEnvKeyValue,
  readInheritedBypassRules
} from './configured-proxy-child-env'
import { defaultProxySession, type ProxySession } from './electron-default-proxy-session'
import { onProxySessionReadinessChanged } from './proxy-session-readiness-listeners'
import { getProxySessionApplicationReadiness, isProxySessionPinnedOverride } from './proxy-settings'
import {
  buildSettingsGoBypassRules,
  excludeTargetsBypassedByNoProxy,
  MAX_PARSED_SYSTEM_PROXIES,
  parseProxyBypassTarget,
  parseSystemProxyRule,
  type ParsedSystemProxyRules
} from './system-proxy-pac-rules'

const SYSTEM_PROXY_LOOPBACK_BYPASS = ['localhost', '127.0.0.1', '::1'] as const
export const DEFAULT_SYSTEM_PROXY_RESOLVE_TIMEOUT_MS = 3_000

// Coalesce concurrent native lookups and session-readiness waits per session so stalled calls cannot pile up reactions.
const inFlightSystemProxyLookups = new WeakMap<ProxySession, Map<string, Promise<string>>>()
const inFlightProxySessionReadiness = new WeakMap<ProxySession, Promise<boolean>>()

// Evict stale or stalled entries whenever session proxy settings transition so recovery can re-probe cleanly.
onProxySessionReadinessChanged((proxySession) => {
  inFlightSystemProxyLookups.delete(proxySession)
  inFlightProxySessionReadiness.delete(proxySession)
})

export type ResolvedChildProxyEnv = {
  env: NodeJS.ProcessEnv | undefined
  fallbackEnvs: NodeJS.ProcessEnv[]
  source:
    | 'inherited'
    | 'settings'
    | 'system'
    | 'unsupported-system-proxy'
    | 'conflicting-system-proxy'
    | 'none'
}

/** Go's net/http.ProxyFromEnvironment reads HTTPS_PROXY/https_proxy for https and HTTP_PROXY/http_proxy for http (never ALL_PROXY). */
function hasInheritedGoProxyForUrls(
  env: NodeJS.ProcessEnv,
  targetUrls: readonly string[],
  platform: NodeJS.Platform
): boolean {
  const schemes = new Set<string>()
  for (const raw of targetUrls) {
    try {
      schemes.add(new URL(raw).protocol)
    } catch {
      continue
    }
  }
  if (schemes.size === 0) {
    return hasAnyInheritedProxyEnv(env)
  }
  return [...schemes].every((scheme) =>
    hasEnvKeyValue(
      env,
      scheme === 'http:' ? ['HTTP_PROXY', 'http_proxy'] : ['HTTPS_PROXY', 'https_proxy'],
      platform
    )
  )
}

function safeDefaultProxySession(): ProxySession | null {
  try {
    return defaultProxySession()
  } catch {
    return null
  }
}

function coalescedResolveProxy(proxySession: ProxySession, targetUrl: string): Promise<string> {
  let byUrl = inFlightSystemProxyLookups.get(proxySession)
  if (!byUrl) {
    byUrl = new Map()
    inFlightSystemProxyLookups.set(proxySession, byUrl)
  }
  const existing = byUrl.get(targetUrl)
  if (existing) {
    return existing
  }
  let raw: Promise<string>
  try {
    raw = Promise.resolve(proxySession.resolveProxy(targetUrl))
  } catch (error) {
    return Promise.reject(error)
  }
  const pending = raw.then(
    (value) => {
      if (byUrl.get(targetUrl) === pending) {
        byUrl.delete(targetUrl)
      }
      return value
    },
    (error) => {
      if (byUrl.get(targetUrl) === pending) {
        byUrl.delete(targetUrl)
      }
      throw error
    }
  )
  byUrl.set(targetUrl, pending)
  return pending
}

function coalescedProxySessionReadiness(proxySession: ProxySession): boolean | Promise<boolean> {
  const existing = inFlightProxySessionReadiness.get(proxySession)
  if (existing) {
    return existing
  }
  const readiness = getProxySessionApplicationReadiness(proxySession)
  if (typeof readiness === 'boolean') {
    return readiness
  }
  const pending = readiness.then(
    (value) => {
      if (inFlightProxySessionReadiness.get(proxySession) === pending) {
        inFlightProxySessionReadiness.delete(proxySession)
      }
      return value
    },
    (error) => {
      if (inFlightProxySessionReadiness.get(proxySession) === pending) {
        inFlightProxySessionReadiness.delete(proxySession)
      }
      throw error
    }
  )
  inFlightProxySessionReadiness.set(proxySession, pending)
  return pending
}

async function awaitBounded<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<{ ok: true; value: T } | { ok: false }> {
  const waiters = sharedPromiseSettlementWaiters(promise)
  if (signal?.aborted || timeoutMs <= 0) {
    return { ok: false }
  }
  try {
    const value = await waiters.wait({ signal, timeoutMs, deferSettled: true })
    return { ok: true, value }
  } catch {
    return { ok: false }
  }
}

/** Precedence: inherited Go-usable proxy env > Orca Settings proxy > OS system proxy (Chromium session). */
export async function resolveConfiguredOrSystemProxyEnv(
  env: NodeJS.ProcessEnv | undefined,
  options: {
    settings?: NetworkProxySettings
    targetUrls: readonly string[]
    proxySession?: ProxySession | null
    platform?: NodeJS.Platform
    signal?: AbortSignal
    resolveTimeoutMs?: number
  }
): Promise<ResolvedChildProxyEnv> {
  const platform = options.platform ?? process.platform
  const baseEnv = env ?? process.env
  if (hasInheritedGoProxyForUrls(baseEnv, options.targetUrls, platform)) {
    return { env, fallbackEnvs: [], source: 'inherited' }
  }
  const unbypassed = excludeTargetsBypassedByNoProxy(
    readInheritedBypassRules(baseEnv, platform),
    options.targetUrls
  )
  if (unbypassed.allBypassed) {
    return { env, fallbackEnvs: [], source: 'none' }
  }
  const activeTargetUrls = unbypassed.targetUrls
  const settings = options.settings ?? readNetworkProxySettings()
  if (settings?.httpProxyUrl?.trim()) {
    const configured = normalizeProxyUrl(settings.httpProxyUrl)
    if (
      !configured.ok ||
      !configured.value ||
      GO_NET_HTTP_UNSUPPORTED_PROXY_PROTOCOLS.has(new URL(configured.value).protocol)
    ) {
      return { env, fallbackEnvs: [], source: 'none' }
    }
    const bypass = buildSettingsGoBypassRules(settings.httpProxyBypassRules, activeTargetUrls)
    if (bypass.allBypassed) {
      return { env, fallbackEnvs: [], source: 'none' }
    }
    return {
      env: applyProxyEnvToChild(baseEnv, configured.value, bypass.rules, {
        preserveExistingSchemeKeys: true,
        platform
      }),
      fallbackEnvs: [],
      source: 'settings'
    }
  }
  if (options.signal?.aborted) {
    return { env, fallbackEnvs: [], source: 'none' }
  }
  const proxySession =
    options.proxySession !== undefined ? options.proxySession : safeDefaultProxySession()
  if (!proxySession) {
    return { env, fallbackEnvs: [], source: 'none' }
  }

  const deadline =
    Date.now() + (options.resolveTimeoutMs ?? DEFAULT_SYSTEM_PROXY_RESOLVE_TIMEOUT_MS)
  if (deadline - Date.now() <= 0) {
    return { env, fallbackEnvs: [], source: 'none' }
  }
  const readiness = coalescedProxySessionReadiness(proxySession)
  if (readiness !== true) {
    if (readiness === false) {
      return { env, fallbackEnvs: [], source: 'none' }
    }
    const settled = await awaitBounded(readiness, deadline - Date.now(), options.signal)
    if (!settled.ok || !settled.value) {
      return { env, fallbackEnvs: [], source: 'none' }
    }
  }
  if (options.signal?.aborted || deadline - Date.now() <= 0) {
    return { env, fallbackEnvs: [], source: 'none' }
  }
  // A session pinned to an app/env override (e.g. HTTP_PROXY-only startup pin) does not reflect OS system policy.
  if (isProxySessionPinnedOverride(proxySession)) {
    return { env, fallbackEnvs: [], source: 'none' }
  }

  const lookups = await Promise.all(
    activeTargetUrls.map(async (targetUrl) => {
      const resolved = await awaitBounded(
        coalescedResolveProxy(proxySession, targetUrl),
        deadline - Date.now(),
        options.signal
      )
      return {
        targetUrl,
        parsed:
          resolved.ok && typeof resolved.value === 'string'
            ? parseSystemProxyRule(resolved.value)
            : null
      }
    })
  )

  const directHosts: string[] = []
  const proxiedRoutes: ParsedSystemProxyRules[] = []
  let hasStrictUnsupported = false
  let allLookupsSucceeded = true
  for (const { targetUrl, parsed } of lookups) {
    if (!parsed) {
      allLookupsSucceeded = false
      continue
    }
    if (parsed.directFirst || (parsed.proxies.length === 0 && parsed.hasDirectFallback)) {
      const host = parseProxyBypassTarget(targetUrl)?.host
      if (host) {
        directHosts.push(host)
      }
    } else if (parsed.proxies.length > 0) {
      proxiedRoutes.push(parsed)
    } else if (parsed.hasUnsupportedProxy && !parsed.hasDirectFallback) {
      hasStrictUnsupported = true
    }
  }

  if (hasStrictUnsupported) {
    return { env, fallbackEnvs: [], source: 'unsupported-system-proxy' }
  }
  if (proxiedRoutes.length === 0) {
    return { env, fallbackEnvs: [], source: 'none' }
  }

  // Only emit proxies permitted by every proxied origin so one Go HTTPS_PROXY never violates another origin's PAC rule.
  const orderedProxies = (
    proxiedRoutes.length === 1
      ? proxiedRoutes[0]!.proxies
      : proxiedRoutes[0]!.proxies.filter((proxy) =>
          proxiedRoutes.slice(1).every((route) => route.proxies.includes(proxy))
        )
  ).slice(0, MAX_PARSED_SYSTEM_PROXIES)
  const allowDirectFallback =
    allLookupsSucceeded && proxiedRoutes.every((route) => route.hasDirectFallback)
  if (orderedProxies.length === 0) {
    return {
      env,
      fallbackEnvs: [],
      source: allowDirectFallback ? 'none' : 'conflicting-system-proxy'
    }
  }
  const extraBypass = [...SYSTEM_PROXY_LOOPBACK_BYPASS, ...directHosts]
  const envs = orderedProxies.map((proxyUrl) =>
    applyProxyEnvToChild(baseEnv, proxyUrl, extraBypass, {
      preserveExistingSchemeKeys: true,
      platform
    })
  )
  if (allowDirectFallback) {
    envs.push(baseEnv)
  }
  return { env: envs[0], fallbackEnvs: envs.slice(1), source: 'system' }
}
