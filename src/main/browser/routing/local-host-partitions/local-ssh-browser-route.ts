import { withTimeout } from '../../cdp/commands/cdp-command-timeout'
import type { Duplex } from 'node:stream'
import type { BrowserNetworkExecutionRouteResolver } from '../../network/execution-routes/browser-network-execution-route-contract'
import type { BrowserNetworkTunnelOpen } from '../../../../shared/browser/network/tunnels/browser-network-tunnel-protocol'
import type { SshTargetSummary } from '../../../../shared/remote-runtime/ssh/ssh-types'
import { openExecutionRouteSocketAsDuplex } from '../../network/tunnels/execution-route-socket-duplex'
import { RemoteBrowserSocksServer } from '../../network/tunnels/remote-browser-socks-server'

const SSH_ROUTE_RESOLVE_BOUND_MS = 15_000
const SSH_LISTEN_BOUND_MS = 5_000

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
}

// Keep the SOCKS port stable across SSH reconnects for sessions already proxied through it.
export class LocalSshBrowserRoute {
  private readonly socks: RemoteBrowserSocksServer
  private executionRoute: Awaited<ReturnType<BrowserNetworkExecutionRouteResolver>> | null = null
  private routePromise: Promise<Awaited<ReturnType<BrowserNetworkExecutionRouteResolver>>> | null =
    null
  private listenPromise: Promise<{ host: string; port: number }> | null = null
  // Cancels a route still being resolved, such as a host relay being installed.
  private readonly closing = new AbortController()
  private closed = false

  constructor(
    private readonly targetId: string,
    private readonly dependencies: LocalSshBrowserRouteDependencies
  ) {
    this.socks = new RemoteBrowserSocksServer({
      open: (target) => this.openTarget(target)
    })
  }

  listen(): Promise<{ host: string; port: number }> {
    if (this.closed) {
      return Promise.reject(new Error('browser_local_route_closed'))
    }
    this.listenPromise ??= this.socks.listen()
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
    if (!this.routePromise) {
      const attempt = new AbortController()
      const signal = AbortSignal.any([this.closing.signal, attempt.signal])
      this.routePromise = withTimeout(
        this.resolveFreshRoute(signal),
        SSH_ROUTE_RESOLVE_BOUND_MS,
        'browser_session_proxy_timeout'
      )
        .catch((error: unknown) => {
          attempt.abort()
          throw error
        })
        .finally(() => {
          this.routePromise = null
        })
    }
    return this.routePromise
  }

  private retireExecutionRoute(): void {
    const stale = this.executionRoute
    this.executionRoute = null
    if (stale) {
      void Promise.resolve(stale.close()).catch(() => {})
    }
  }

  private async resolveFreshRoute(
    signal: AbortSignal
  ): Promise<Awaited<ReturnType<BrowserNetworkExecutionRouteResolver>>> {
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
      signal
    })
    if (signal.aborted) {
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

const routesByTargetId = new Map<string, Promise<LocalSshBrowserRoute>>()

async function defaultDependencies(): Promise<LocalSshBrowserRouteDependencies> {
  const [{ resolveBrowserNetworkExecutionRoute }, authority] = await Promise.all([
    import('../../network/execution-routes/browser-network-execution-route-dispatch'),
    import('../../../ssh/connection/authority/ssh-provider-authority')
  ])
  return {
    resolveExecutionRoute: resolveBrowserNetworkExecutionRoute,
    getAuthority: (targetId) => authority.getSshProviderAuthority(targetId)
  }
}

export async function retainLocalSshBrowserRoute(
  targetId: string,
  dependencies?: LocalSshBrowserRouteDependencies
): Promise<{ host: '127.0.0.1'; port: number }> {
  let creation = routesByTargetId.get(targetId)
  if (!creation) {
    creation = Promise.resolve(dependencies ?? defaultDependencies()).then((resolved) => {
      if (routesByTargetId.get(targetId) !== creation) {
        throw new Error('browser_local_route_closed')
      }
      return new LocalSshBrowserRoute(targetId, resolved)
    })
    routesByTargetId.set(targetId, creation)
  }
  try {
    const route = await creation
    if (routesByTargetId.get(targetId) !== creation) {
      throw new Error('browser_local_route_closed')
    }
    const address = await withTimeout(
      route.listen(),
      SSH_LISTEN_BOUND_MS,
      'browser_session_proxy_timeout'
    )
    if (routesByTargetId.get(targetId) !== creation) {
      throw new Error('browser_local_route_closed')
    }
    return { host: '127.0.0.1', port: address.port }
  } catch (error) {
    if (routesByTargetId.get(targetId) === creation) {
      routesByTargetId.delete(targetId)
      void creation.then((route) => route.close()).catch(() => {})
    }
    throw error
  }
}

export async function probeLocalSshBrowserRouteForwarding(
  targetId: string
): Promise<'ok' | 'forwarding-blocked' | 'ssh-unavailable'> {
  const route = await routesByTargetId.get(targetId)?.catch(() => null)
  return route ? route.probeForwarding() : 'ssh-unavailable'
}

async function closeRoute(creation: Promise<LocalSshBrowserRoute>): Promise<void> {
  const route = await creation.catch(() => null)
  await route?.close()
}

export async function closeLocalSshBrowserRouteForTarget(targetId: string): Promise<void> {
  const creation = routesByTargetId.get(targetId)
  if (!creation) {
    return
  }
  routesByTargetId.delete(targetId)
  await withTimeout(closeRoute(creation), 1_000, 'browser_session_proxy_timeout')
}

export async function closeAllLocalSshBrowserRoutes(): Promise<void> {
  const routes = [...routesByTargetId.values()]
  routesByTargetId.clear()
  await Promise.all(routes.map((creation) => closeRoute(creation).catch(() => {})))
}
