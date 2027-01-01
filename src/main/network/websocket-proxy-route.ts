import { lookup as dnsLookup, type LookupAddress } from 'node:dns'
import type { LookupFunction } from 'node:net'
import { readNetworkProxySettings } from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import type { ProxyLookupSession } from './electron-default-proxy-session'
import { resolveEnvProxyUrlForWebSocket } from '../../shared/network/websocket/env-proxy-websocket-agent'
import {
  RoutedWebSocketAgent,
  type WebSocketProxyResolver,
  type WebSocketRoute
} from '../../shared/network/websocket/routed-websocket-agent'
import { getDesktopOsTrustContext } from './desktop-os-trust-context'
import { onProxySessionReadinessChanged } from './proxy-session-readiness-listeners'
import { resolveConfiguredOrSystemProxyEnv } from './system-proxy-child-env'
import { safeDefaultProxySession } from './system-proxy-lookup-cache'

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
export async function lookupWebSocketRoute(
  target: URL,
  proxySession?: ProxyLookupSession
): Promise<WebSocketRoute | null> {
  const httpTarget = new URL(target.href)
  httpTarget.protocol = target.protocol === 'wss:' ? 'https:' : 'http:'
  const settings = proxySession ? readNetworkProxySettings() : null
  let resolved: Awaited<ReturnType<typeof resolveConfiguredOrSystemProxyEnv>> | null
  try {
    resolved = await resolveConfiguredOrSystemProxyEnv(undefined, {
      proxySession,
      targetUrls: [httpTarget.href]
    })
  } catch {
    resolved = null
  }
  if (proxySession) {
    const current = readNetworkProxySettings()
    if (
      current?.httpProxyUrl !== settings?.httpProxyUrl ||
      current?.httpProxyBypassRules !== settings?.httpProxyBypassRules
    ) {
      throw new Error('Proxy settings changed during relay lookup')
    }
  }
  const proxy = resolveEnvProxyUrlForWebSocket(target, resolved?.env ?? process.env)
  return proxy ? { proxy, directFallback: resolved?.source === 'system' } : null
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

/**
 * Node resolves on libuv's 4-thread pool, which file calls stuck on a hung folder fill for as long
 * as they hang (#62877); Chromium resolves off it. Node hosts have no session and keep dns.lookup.
 */
const chromiumHostLookup: LookupFunction = (hostname, options, callback) => {
  const session = safeDefaultProxySession()
  const resolveHost = session?.resolveHost?.bind(session)
  if (!resolveHost) {
    dnsLookup(hostname, options, callback)
    return
  }
  const family =
    options.family === 4 || options.family === 'IPv4'
      ? 4
      : options.family === 6 || options.family === 'IPv6'
        ? 6
        : 0
  // Settles on a later tick, like dns.lookup; a sync throw (a session torn down at quit) fails the dial.
  Promise.resolve()
    .then(() =>
      resolveHost(hostname, family ? { queryType: family === 4 ? 'A' : 'AAAA' } : undefined)
    )
    .then(
      ({ endpoints }) => {
        const addresses: LookupAddress[] = []
        for (const { address, family: kind } of endpoints) {
          if (kind !== 'unspec' && (!family || family === (kind === 'ipv4' ? 4 : 6))) {
            addresses.push({ address, family: kind === 'ipv4' ? 4 : 6 })
          }
        }
        if (addresses.length === 0) {
          // Node's happy-eyeballs dial throws on an empty list.
          const error: NodeJS.ErrnoException = new Error(`getaddrinfo ENOTFOUND ${hostname}`)
          error.code = 'ENOTFOUND'
          callback(error, '')
        } else if (options.all) {
          callback(null, addresses)
        } else {
          callback(null, addresses[0].address, addresses[0].family)
        }
      },
      (error: Error) => callback(error, '')
    )
}

/** Returns a selector over a wss/ws RoutedWebSocketAgent pair that tracks proxy readiness changes. */
export function createRoutedWebSocketAgentSelector(
  resolveProxy: WebSocketProxyResolver = resolveWebSocketProxy
): (url: string) => RoutedWebSocketAgent {
  const secure = new RoutedWebSocketAgent({
    secure: true,
    resolveProxy,
    lookup: chromiumHostLookup,
    resolveTrust: getDesktopOsTrustContext
  })
  const plain = new RoutedWebSocketAgent({
    secure: false,
    resolveProxy,
    lookup: chromiumHostLookup
  })
  for (const ref of liveAgents) {
    if (!ref.deref()) {
      liveAgents.delete(ref)
    }
  }
  liveAgents.add(new WeakRef(secure))
  liveAgents.add(new WeakRef(plain))
  return (url) => (/^wss:/i.test(url) ? secure : plain)
}
