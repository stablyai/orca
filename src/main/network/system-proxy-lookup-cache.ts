import {
  defaultProxySession,
  type ProxySession,
  type ProxyLookupSession
} from './electron-default-proxy-session'
import { onProxySessionReadinessChanged } from './proxy-session-readiness-listeners'
import { getProxySessionApplicationReadiness } from './proxy-settings'

const MAX_CACHED_SYSTEM_PROXY_URLS = 32

type CachedSystemProxyLookup = {
  value: string
  expiresAt: number
}

type InFlightSystemProxyLookup = {
  promise: Promise<string>
  cacheTtlMs: number
}

// Coalesce concurrent native lookups and session-readiness waits per session so stalled calls cannot pile up reactions.
const inFlightSystemProxyLookups = new WeakMap<
  ProxyLookupSession,
  Map<string, InFlightSystemProxyLookup>
>()
const inFlightProxySessionReadiness = new WeakMap<ProxyLookupSession, Promise<boolean>>()
const settledSystemProxyLookups = new WeakMap<
  ProxyLookupSession,
  Map<string, CachedSystemProxyLookup>
>()
const lookupCacheGenerations = new WeakMap<ProxyLookupSession, number>()

function bumpLookupCacheGeneration(proxySession: ProxyLookupSession): void {
  lookupCacheGenerations.set(proxySession, (lookupCacheGenerations.get(proxySession) ?? 0) + 1)
}

export function safeDefaultProxySession(): ProxySession | null {
  try {
    return defaultProxySession()
  } catch {
    return null
  }
}

export function invalidateSystemProxyLookupCache(proxySession?: ProxySession | null): void {
  const session = proxySession !== undefined ? proxySession : safeDefaultProxySession()
  if (!session) {
    return
  }
  settledSystemProxyLookups.delete(session)
  bumpLookupCacheGeneration(session)
}

// Evict stale or stalled entries whenever session proxy settings transition so recovery can re-probe cleanly.
onProxySessionReadinessChanged((proxySession) => {
  inFlightSystemProxyLookups.delete(proxySession)
  inFlightProxySessionReadiness.delete(proxySession)
  settledSystemProxyLookups.delete(proxySession)
  bumpLookupCacheGeneration(proxySession)
})

export function readCachedSystemProxyLookup(
  proxySession: ProxyLookupSession,
  targetUrl: string,
  now: number
): string | undefined {
  const byUrl = settledSystemProxyLookups.get(proxySession)
  const entry = byUrl?.get(targetUrl)
  if (!entry) {
    return undefined
  }
  if (entry.expiresAt <= now) {
    byUrl?.delete(targetUrl)
    return undefined
  }
  return entry.value
}

function writeCachedSystemProxyLookup(
  proxySession: ProxyLookupSession,
  targetUrl: string,
  value: string,
  ttlMs: number
): void {
  const now = Date.now()
  let byUrl = settledSystemProxyLookups.get(proxySession)
  if (!byUrl) {
    byUrl = new Map()
    settledSystemProxyLookups.set(proxySession, byUrl)
  }
  byUrl.delete(targetUrl)
  if (byUrl.size >= MAX_CACHED_SYSTEM_PROXY_URLS) {
    for (const [key, entry] of byUrl) {
      if (entry.expiresAt <= now) {
        byUrl.delete(key)
      }
    }
    if (byUrl.size >= MAX_CACHED_SYSTEM_PROXY_URLS) {
      const oldest = byUrl.keys().next().value
      if (oldest !== undefined) {
        byUrl.delete(oldest)
      }
    }
  }
  byUrl.set(targetUrl, { value, expiresAt: now + ttlMs })
}

export function coalescedResolveProxy(
  proxySession: ProxyLookupSession,
  targetUrl: string,
  cacheTtlMs = 0
): Promise<string> {
  let byUrl = inFlightSystemProxyLookups.get(proxySession)
  if (!byUrl) {
    byUrl = new Map()
    inFlightSystemProxyLookups.set(proxySession, byUrl)
  }
  const existing = byUrl.get(targetUrl)
  if (existing) {
    if (cacheTtlMs > existing.cacheTtlMs) {
      existing.cacheTtlMs = cacheTtlMs
    }
    return existing.promise
  }
  const generation = lookupCacheGenerations.get(proxySession) ?? 0
  let raw: Promise<string>
  try {
    raw = Promise.resolve(proxySession.resolveProxy(targetUrl))
  } catch (error) {
    return Promise.reject(error)
  }
  let currentCacheTtlMs = cacheTtlMs
  const pending = raw.then(
    (value) => {
      if (
        inFlightSystemProxyLookups.get(proxySession) === byUrl &&
        byUrl.get(targetUrl) === entry
      ) {
        byUrl.delete(targetUrl)
        if (
          currentCacheTtlMs > 0 &&
          (lookupCacheGenerations.get(proxySession) ?? 0) === generation &&
          typeof value === 'string' &&
          value.trim().length > 0
        ) {
          writeCachedSystemProxyLookup(proxySession, targetUrl, value, currentCacheTtlMs)
        }
      }
      return value
    },
    (error) => {
      if (
        inFlightSystemProxyLookups.get(proxySession) === byUrl &&
        byUrl.get(targetUrl) === entry
      ) {
        byUrl.delete(targetUrl)
      }
      throw error
    }
  )
  const entry: InFlightSystemProxyLookup = {
    promise: pending,
    get cacheTtlMs() {
      return currentCacheTtlMs
    },
    set cacheTtlMs(ttlMs: number) {
      currentCacheTtlMs = ttlMs
    }
  }
  byUrl.set(targetUrl, entry)
  return pending
}

export function coalescedProxySessionReadiness(
  proxySession: ProxyLookupSession
): boolean | Promise<boolean> {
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
