import type { Duplex } from 'node:stream'
import type { BrowserNetworkExecutionRouteResolver } from '../../network/execution-routes/browser-network-execution-route-contract'
import type { createRemoteBrowserHttpsProxy } from '../../network/tunnels/remote-browser-https-proxy'
import type { BrowserNetworkTunnelOpen } from '#shared/browser/network/tunnels/browser-network-tunnel-protocol'
import type { SshTargetSummary } from '#shared/remote-runtime/ssh/ssh-types'
import { openExecutionRouteSocketAsDuplex } from '../../network/tunnels/execution-route-socket-duplex'
import { RemoteBrowserSocksServer } from '../../network/tunnels/remote-browser-socks-server'
import type { BrowserRouteProxyEndpoint } from '../sessions/browser-route-session-policy'

/** Any registered target may carry a route, including the runtime-owned ones recipes connect. */
export function requireLocalSshBrowserRouteTarget(
  target: Pick<SshTargetSummary, 'generation'> | undefined,
  expectedGeneration?: unknown
): void {
  if (!target) {
    throw new Error('browser_local_route_target_invalid')
  }
  if (
    expectedGeneration !== undefined &&
    (typeof expectedGeneration !== 'number' || target.generation !== expectedGeneration)
  ) {
    throw new Error('browser_local_route_target_stale')
  }
}

export type LocalSshBrowserRouteDependencies = {
  resolveExecutionRoute: BrowserNetworkExecutionRouteResolver
  getAuthority: (targetId: string) => { providerEpoch: string; connectionGeneration: number }
  createProxy?: typeof createRemoteBrowserHttpsProxy
}

// Keep the SOCKS port stable across SSH reconnects for sessions already proxied through it.
export class LocalSshBrowserRoute {
  private readonly certificate?: string
  private readonly socks: RemoteBrowserSocksServer
  private executionRoute: Awaited<ReturnType<BrowserNetworkExecutionRouteResolver>> | null = null
  private routePromise: Promise<Awaited<ReturnType<BrowserNetworkExecutionRouteResolver>>> | null =
    null
  private listenPromise: Promise<BrowserRouteProxyEndpoint> | null = null
  // Cancels a route still being resolved, such as a host relay being installed.
  private readonly closing = new AbortController()
  private closed = false

  constructor(
    private readonly targetId: string,
    private readonly dependencies: LocalSshBrowserRouteDependencies
  ) {
    const open = (target: BrowserNetworkTunnelOpen) => this.openTarget(target)
    const proxy = dependencies.createProxy?.(open)
    this.certificate = proxy?.certificate
    this.socks = new RemoteBrowserSocksServer({ open, serve: proxy?.serve })
  }

  listen(): Promise<BrowserRouteProxyEndpoint> {
    if (this.closed) {
      return Promise.reject(new Error('browser_local_route_closed'))
    }
    this.listenPromise ??= this.socks
      .listen()
      .then((address) =>
        this.certificate
          ? { host: '127.0.0.1', port: address.port, certificate: this.certificate }
          : { host: '127.0.0.1', port: address.port }
      )
    return this.listenPromise
  }

  async close(): Promise<void> {
    if (this.closed) {
      return
    }
    this.closed = true
    this.closing.abort()
    const route = this.executionRoute
    this.executionRoute = null
    await Promise.all([this.socks.close(), route ? route.close() : Promise.resolve()])
  }

  private async openTarget(target: BrowserNetworkTunnelOpen): Promise<Duplex> {
    const route = await this.requireExecutionRoute()
    return openExecutionRouteSocketAsDuplex(route.connect(target))
  }

  /** Resolving the route probes the host's forwarding policy and starts a relay where forwarding stops at loopback. */
  async probeForwarding(): Promise<'ok' | 'forwarding-blocked' | 'ssh-unavailable'> {
    let route: Awaited<ReturnType<BrowserNetworkExecutionRouteResolver>>
    try {
      // A host that refused forwarding may run the relay now (Node installed, a session slot free).
      if (this.executionRoute?.forwardingBlocked) {
        this.retireExecutionRoute()
      }
      route = await this.requireExecutionRoute()
    } catch {
      return 'ssh-unavailable'
    }
    return route.forwardingBlocked ? 'forwarding-blocked' : 'ok'
  }

  private async requireExecutionRoute(): Promise<
    Awaited<ReturnType<BrowserNetworkExecutionRouteResolver>>
  > {
    if (this.closed) {
      throw new Error('browser_local_route_closed')
    }
    const current = this.executionRoute
    if (current?.isValid()) {
      return current
    }
    this.routePromise ??= this.resolveFreshRoute().finally(() => {
      this.routePromise = null
    })
    return this.routePromise
  }

  private retireExecutionRoute(): void {
    const stale = this.executionRoute
    this.executionRoute = null
    if (stale) {
      void Promise.resolve(stale.close()).catch(() => {})
    }
  }

  private async resolveFreshRoute(): Promise<
    Awaited<ReturnType<BrowserNetworkExecutionRouteResolver>>
  > {
    this.retireExecutionRoute()
    const authority = this.dependencies.getAuthority(this.targetId)
    const route = await this.dependencies.resolveExecutionRoute({
      executionHost: {
        kind: 'ssh',
        targetId: this.targetId,
        providerEpoch: authority.providerEpoch,
        connectionGeneration: authority.connectionGeneration
      },
      // SSH uses executionHost authority; runtimeId and runtimeRevision apply only to native/WSL.
      runtimeId: 'local-ssh-browser-route',
      runtimeRevision: 0,
      signal: this.closing.signal
    })
    if (this.closed) {
      void Promise.resolve(route.close()).catch(() => {})
      throw new Error('browser_local_route_closed')
    }
    this.executionRoute = route
    void route.whenInvalidated?.then(() => {
      if (this.executionRoute === route) {
        this.executionRoute = null
      }
      void Promise.resolve(route.close()).catch(() => {})
    })
    return route
  }
}

export type HostedSshBrowserRoute = {
  listen(signal?: AbortSignal): Promise<BrowserRouteProxyEndpoint>
  probeForwarding(signal?: AbortSignal): Promise<'ok' | 'forwarding-blocked' | 'ssh-unavailable'>
  close(): Promise<void>
}

export type HostedSshBrowserRouteFactory = (
  targetId: string,
  onEndpoint: (endpoint: BrowserRouteProxyEndpoint) => Promise<void>
) => HostedSshBrowserRoute

let createHostedRoute: HostedSshBrowserRouteFactory | undefined
let onEndpointChanged:
  | ((targetId: string, endpoint: BrowserRouteProxyEndpoint) => Promise<void>)
  | undefined
let hasLivePartitions: ((targetId: string) => boolean) | undefined

export function setHostedSshBrowserRouteFactory(
  factory: HostedSshBrowserRouteFactory | undefined
): void {
  createHostedRoute = factory
}

export function hasHostedSshBrowserRouteFactory(): boolean {
  return createHostedRoute !== undefined
}

export function setLocalSshBrowserRouteRuntime(runtime: {
  onEndpoint: (targetId: string, endpoint: BrowserRouteProxyEndpoint) => Promise<void>
  hasLivePartitions: (targetId: string) => boolean
}): void {
  onEndpointChanged = runtime.onEndpoint
  hasLivePartitions = runtime.hasLivePartitions
}

const routesByTargetId = new Map<string, LocalSshBrowserRoute | HostedSshBrowserRoute>()
const hostedWaiters = new Map<HostedSshBrowserRoute, number>()

export async function localSshBrowserRouteDependencies(): Promise<LocalSshBrowserRouteDependencies> {
  const [{ resolveBrowserNetworkExecutionRoute }, authority] = await Promise.all([
    import('../../network/execution-routes/browser-network-execution-route-dispatch'),
    import('../../../ssh/connection/authority/ssh-provider-authority')
  ])
  return {
    resolveExecutionRoute: resolveBrowserNetworkExecutionRoute,
    getAuthority: (targetId) => authority.getSshProviderAuthority(targetId)
  }
}

async function retainHostedSshBrowserRoute(
  targetId: string,
  factory: HostedSshBrowserRouteFactory,
  signal?: AbortSignal
): Promise<BrowserRouteProxyEndpoint> {
  let route = routesByTargetId.get(targetId)
  if (!route || route instanceof LocalSshBrowserRoute) {
    route = factory(
      targetId,
      (endpoint) => onEndpointChanged?.(targetId, endpoint) ?? Promise.resolve()
    )
    routesByTargetId.set(targetId, route)
  }
  hostedWaiters.set(route, (hostedWaiters.get(route) ?? 0) + 1)
  try {
    return await route.listen(signal)
  } catch (error) {
    const keepHosted = (hostedWaiters.get(route) ?? 1) > 1 || hasLivePartitions?.(targetId) === true
    if (!keepHosted && routesByTargetId.get(targetId) === route) {
      routesByTargetId.delete(targetId)
      void route.close().catch(() => {})
    }
    throw error
  } finally {
    const remaining = (hostedWaiters.get(route) ?? 1) - 1
    if (remaining > 0) {
      hostedWaiters.set(route, remaining)
    } else {
      hostedWaiters.delete(route)
    }
  }
}

export async function retainLocalSshBrowserRoute(
  targetId: string,
  dependencies?: LocalSshBrowserRouteDependencies,
  signal?: AbortSignal
): Promise<BrowserRouteProxyEndpoint> {
  if (createHostedRoute !== undefined && dependencies === undefined) {
    return retainHostedSshBrowserRoute(targetId, createHostedRoute, signal)
  }
  let route = routesByTargetId.get(targetId)
  if (!route) {
    route = new LocalSshBrowserRoute(
      targetId,
      dependencies ?? (await localSshBrowserRouteDependencies())
    )
    routesByTargetId.set(targetId, route)
  }
  try {
    const address = await route.listen()
    return { host: '127.0.0.1', port: address.port }
  } catch (error) {
    if (routesByTargetId.get(targetId) === route) {
      routesByTargetId.delete(targetId)
    }
    void route.close().catch(() => {})
    throw error
  }
}

export async function probeLocalSshBrowserRouteForwarding(
  targetId: string,
  signal?: AbortSignal
): Promise<'ok' | 'forwarding-blocked' | 'ssh-unavailable'> {
  const route = routesByTargetId.get(targetId)
  if (!route) {
    return 'ssh-unavailable'
  }
  return route instanceof LocalSshBrowserRoute
    ? route.probeForwarding()
    : route.probeForwarding(signal)
}

export async function closeLocalSshBrowserRouteForTarget(targetId: string): Promise<void> {
  const route = routesByTargetId.get(targetId)
  if (!route) {
    return
  }
  routesByTargetId.delete(targetId)
  await route.close()
}

export async function closeAllLocalSshBrowserRoutes(): Promise<void> {
  const routes = [...routesByTargetId.values()]
  routesByTargetId.clear()
  await Promise.all(routes.map((route) => route.close().catch(() => {})))
}
