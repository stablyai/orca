import * as tls from 'node:tls'
import { readNetworkProxySettings } from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import { normalizeProxyCaPath } from '../../shared/network/network-proxy'
import { resolveEnvProxyUrlForWebSocket } from '../../shared/network/websocket/env-proxy-websocket-agent'
import {
  RoutedWebSocketAgent,
  type WebSocketProxyResolver,
  type WebSocketRoute
} from '../../shared/network/websocket/routed-websocket-agent'
import { loadProxyCaBundle } from './proxy-ca-bundle'
import { onProxySessionReadinessChanged } from './proxy-session-readiness-listeners'
import { resolveConfiguredOrSystemProxyEnv } from './system-proxy-child-env'

// Data dials follow their control within seconds: one lookup serves them all, and a proxy
// change (settings or a new session policy) starts over at once.
export const WEBSOCKET_ROUTE_CACHE_MS = 10_000
const MAX_CACHED_ORIGINS = 32

/**
 * The route a main-process WebSocket to `target` takes, in the same order as child processes: the
 * inherited proxy environment, then Orca's proxy setting, then the OS proxy (PAC included) as the
 * Chromium session resolves it. SOCKS-only routes, lookups that time out and hosts without a
 * session use the environment alone, which was the only source before. An OS-sourced proxy was
 * never used before, so a tunnel through it that fails dials directly (directFallback); the
 * environment and Orca's setting are explicit choices and stay strict.
 */
export async function lookupWebSocketRoute(target: URL): Promise<WebSocketRoute | null> {
  const httpTarget = new URL(target.href)
  httpTarget.protocol = target.protocol === 'wss:' ? 'https:' : 'http:'
  let resolved: Awaited<ReturnType<typeof resolveConfiguredOrSystemProxyEnv>> | null
  try {
    resolved = await resolveConfiguredOrSystemProxyEnv(undefined, {
      targetUrls: [httpTarget.href]
    })
  } catch {
    resolved = null
  }
  const proxy = resolveEnvProxyUrlForWebSocket(target, resolved?.env ?? process.env)
  if (!proxy) {
    return null
  }
  const ca = resolved?.source === 'settings' ? await loadConfiguredProxyCaList() : undefined
  return { proxy, directFallback: resolved?.source === 'system', ...(ca ? { ca } : {}) }
}

/** Default roots plus the configured proxy CA bundle; only Orca's own proxy setting carries one. */
async function loadConfiguredProxyCaList(): Promise<string[] | undefined> {
  const caPath = normalizeProxyCaPath(readNetworkProxySettings()?.httpProxyCaPath)
  if (!caPath.ok || !caPath.value) {
    return undefined
  }
  const { bundle } = await loadProxyCaBundle(caPath.value)
  return bundle?.pemBlocks.length
    ? [...tls.getCACertificates('default'), ...bundle.pemBlocks]
    : undefined
}

export function createCachedWebSocketRouteResolver(
  lookup: WebSocketProxyResolver = lookupWebSocketRoute,
  now: () => number = Date.now
): { resolve: WebSocketProxyResolver; clear: () => void } {
  const cache = new Map<
    string,
    { settings: string; at: number; route: Promise<WebSocketRoute | null> }
  >()
  const resolve: WebSocketProxyResolver = (target) => {
    const settings = JSON.stringify(readNetworkProxySettings() ?? null)
    const cached = cache.get(target.origin)
    if (cached && cached.settings === settings && now() - cached.at < WEBSOCKET_ROUTE_CACHE_MS) {
      return cached.route
    }
    const route = lookup(target)
    cache.delete(target.origin)
    cache.set(target.origin, { settings, at: now(), route })
    if (cache.size > MAX_CACHED_ORIGINS) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) {
        cache.delete(oldest)
      }
    }
    // A failed lookup is never served from the cache.
    route.catch(() => {
      if (cache.get(target.origin)?.route === route) {
        cache.delete(target.origin)
      }
    })
    return route
  }
  return { resolve, clear: () => cache.clear() }
}

const defaultResolver = createCachedWebSocketRouteResolver()
// One listener per process, holding agents weakly, so selectors made per broker or client never
// pile up listeners or keep a closed owner's agents alive.
const liveAgents = new Set<WeakRef<RoutedWebSocketAgent>>()
onProxySessionReadinessChanged(() => {
  defaultResolver.clear()
  for (const ref of liveAgents) {
    const agent = ref.deref()
    if (agent) {
      agent.forgetFailedProxies()
    } else {
      liveAgents.delete(ref)
    }
  }
})

const resolveWebSocketProxy: WebSocketProxyResolver = defaultResolver.resolve

/** Returns a selector over a wss/ws RoutedWebSocketAgent pair that tracks proxy readiness changes. */
export function createRoutedWebSocketAgentSelector(
  resolveProxy: WebSocketProxyResolver = resolveWebSocketProxy
): (url: string) => RoutedWebSocketAgent {
  const secure = new RoutedWebSocketAgent({ secure: true, resolveProxy })
  const plain = new RoutedWebSocketAgent({ secure: false, resolveProxy })
  for (const ref of liveAgents) {
    if (!ref.deref()) {
      liveAgents.delete(ref)
    }
  }
  liveAgents.add(new WeakRef(secure))
  liveAgents.add(new WeakRef(plain))
  return (url) => (/^wss:/i.test(url) ? secure : plain)
}
