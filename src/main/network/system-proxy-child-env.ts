import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import { normalizeProxyUrl, type NetworkProxySettings } from '../../shared/network/network-proxy'
import { readNetworkProxySettings } from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import {
  applyProxyEnvToChild,
  GO_NET_HTTP_UNSUPPORTED_PROXY_PROTOCOLS,
  hasAnyInheritedProxyEnv,
  hasEnvKeyValue
} from './configured-proxy-child-env'
import { defaultProxySession, type ProxySession } from './electron-default-proxy-session'
import { getProxySessionApplicationReadiness } from './proxy-settings'
import {
  buildSettingsGoBypassRules,
  parseProxyBypassTarget,
  parseSystemProxyRule,
  type ParsedSystemProxyRules
} from './system-proxy-pac-rules'

const SYSTEM_PROXY_LOOPBACK_BYPASS = ['localhost', '127.0.0.1', '::1'] as const
const DEFAULT_SYSTEM_PROXY_RESOLVE_TIMEOUT_MS = 3_000

// Coalesce concurrent native resolveProxy calls per session+URL so cancelled callers cannot pile up lookups.
const inFlightSystemProxyLookups = new WeakMap<ProxySession, Map<string, Promise<string>>>()

export type ResolvedChildProxyEnv = {
  env: NodeJS.ProcessEnv | undefined
  fallbackEnvs: NodeJS.ProcessEnv[]
  source: 'inherited' | 'settings' | 'system' | 'unsupported-system-proxy' | 'none'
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
  const pending = Promise.resolve()
    .then(() => proxySession.resolveProxy(targetUrl))
    .finally(() => {
      if (byUrl.get(targetUrl) === pending) {
        byUrl.delete(targetUrl)
      }
    })
  byUrl.set(targetUrl, pending)
  return pending
}

async function awaitBounded<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<{ ok: true; value: T } | { ok: false }> {
  if (signal?.aborted || timeoutMs <= 0) {
    promise.catch(() => {})
    return { ok: false }
  }
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('System proxy resolution timed out')), timeoutMs)
    timer.unref?.()
  })
  try {
    const value = await waitForPromiseWithSignal(Promise.race([promise, timeoutPromise]), signal)
    return { ok: true, value }
  } catch {
    promise.catch(() => {})
    return { ok: false }
  } finally {
    if (timer !== null) {
      clearTimeout(timer)
    }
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
    const bypass = buildSettingsGoBypassRules(settings.httpProxyBypassRules, options.targetUrls)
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
  const readiness = getProxySessionApplicationReadiness(proxySession)
  if (readiness !== true) {
    const settled = await awaitBounded(
      Promise.resolve(readiness),
      deadline - Date.now(),
      options.signal
    )
    if (!settled.ok || !settled.value) {
      return { env, fallbackEnvs: [], source: 'none' }
    }
  }
  if (options.signal?.aborted) {
    return { env, fallbackEnvs: [], source: 'none' }
  }

  const lookups = await Promise.all(
    options.targetUrls.map(async (targetUrl) => {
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
  for (const { targetUrl, parsed } of lookups) {
    if (!parsed) {
      continue
    }
    if (parsed.directFirst) {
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

  const orderedProxies = [...new Set(proxiedRoutes.flatMap((route) => route.proxies))]
  const extraBypass = [...SYSTEM_PROXY_LOOPBACK_BYPASS, ...directHosts]
  const envs = orderedProxies.map((proxyUrl) =>
    applyProxyEnvToChild(baseEnv, proxyUrl, extraBypass, {
      preserveExistingSchemeKeys: true,
      platform
    })
  )
  if (proxiedRoutes.every((route) => route.hasDirectFallback)) {
    envs.push(baseEnv)
  }
  return { env: envs[0], fallbackEnvs: envs.slice(1), source: 'system' }
}
