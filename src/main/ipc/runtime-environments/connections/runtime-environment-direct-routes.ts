import { isSafeTimerDelayMs } from '../../../../shared/concurrency/timer-delay'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import {
  getPreferredPairedRuntimeConnection,
  type KnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeHostStatusResponse } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import { environmentRouteBinding } from '../../../../shared/remote-runtime/host-store/runtime-environment-route-binding'
import { runtimeEnvironmentRoutes } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { isRuntimeRelayEndpoint } from '../../../../shared/remote-runtime/pairing/runtime-relay-endpoint'
import { sharedHostKey } from '../../../../shared/remote-runtime/pairing/shared-host-keys'
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'
import { isDirectPairing } from '../../../../shared/remote-runtime/routes/direct-route-address'
import { DirectRouteController } from '../../../../shared/remote-runtime/routes/direct-route-controller'
import {
  RouteError,
  routePreferences
} from '../../../../shared/remote-runtime/routes/route-preferences'
import { getRuntimeDesktopSurface } from '../../../runtime/construction/runtime-desktop-surface'
import { onRuntimeEnvironmentRemoved } from '../catalog/runtime-environment-removal-hooks'
import { isRuntimeEnvironmentManuallyDisconnected } from '../connectivity/runtime-environment-manual-disconnect'
import {
  requestConnections,
  sharedControlConnections
} from './runtime-environment-connection-caches'
import {
  DirectProbeFailure,
  discoverDesktopRoutes,
  probeDesktopRoute
} from './runtime-environment-direct-probe'
import { IndependentDesktopRoutes } from './runtime-environment-independent-routes'

type Controller = DirectRouteController<RuntimeHostStatusResponse>
const owners = new Map<string, DesktopDirectRoutes>()

export function releaseDesktopRoutes(id: string): void {
  owners.get(id)?.dispose()
  owners.delete(id)
}
onRuntimeEnvironmentRemoved(releaseDesktopRoutes)

export function resumeDesktopRoutes(): void {
  for (const owner of owners.values()) {
    owner.resume()
  }
}

export function desktopRoutes(
  root: string,
  env: KnownRuntimeEnvironment
): DesktopDirectRoutes | null {
  const raw = getPreferredPairedRuntimeConnection(env)
  if (
    env.connectionDependency ||
    env.orcadDeployment ||
    env.sshAccess ||
    env.pendingSshAccessOperation ||
    env.source === 'ephemeral-vm' ||
    sharedHostKey(env.id) ||
    isRuntimeRelayEndpoint(raw.endpoint) ||
    !isDirectPairing(raw.endpoint) ||
    raw.credential.kind !== 'token' ||
    raw.credential.teammateView
  ) {
    return null
  }
  const current = owners.get(env.id)
  const binding = environmentRouteBinding(env)
  if (current && current.root === root && current.binding === binding) {
    return current
  }
  current?.dispose()
  const owner = new DesktopDirectRoutes(root, env, raw, binding)
  owners.set(env.id, owner)
  return owner
}

export function routedConnection(
  root: string,
  env: KnownRuntimeEnvironment
): PairedRuntimeConnection {
  return desktopRoutes(root, env)?.connection ?? getPreferredPairedRuntimeConnection(env)
}

async function withRouteDeadline<T>(
  timeoutMs: number,
  signal: AbortSignal | undefined,
  run: (waiter: AbortSignal) => Promise<T>
): Promise<T> {
  if (!isSafeTimerDelayMs(timeoutMs)) {
    throw new RemoteRuntimeClientError('invalid_argument', 'Invalid route timeout.')
  }
  const deadline = AbortSignal.timeout(timeoutMs)
  const waiter = signal ? AbortSignal.any([signal, deadline]) : deadline
  try {
    waiter.throwIfAborted()
    return await waitForPromiseWithSignal(run(waiter), waiter)
  } catch (error) {
    if (deadline.aborted && !signal?.aborted) {
      throw new RemoteRuntimeClientError(
        'runtime_timeout',
        'Timed out waiting for a remote address.'
      )
    }
    throw error
  }
}

export async function prepareRoutedConnection(
  root: string,
  env: KnownRuntimeEnvironment,
  signal?: AbortSignal,
  timeoutMs = 15_000
): Promise<PairedRuntimeConnection> {
  const connection = routedConnection(root, env)
  const route = connection.directRoute
  if (route) {
    await withRouteDeadline(timeoutMs, signal, (waiter) => route.prepare(waiter))
  }
  return connection
}

export function observeRoutedConnection<T>(
  root: string,
  env: KnownRuntimeEnvironment,
  signal: AbortSignal | undefined,
  timeoutMs: number,
  read: (connection: PairedRuntimeConnection, signal?: AbortSignal) => Promise<T>
): Promise<T> {
  const connection = routedConnection(root, env)
  const independent = connection.directRoute?.independent
  if (!independent) {
    return read(connection, signal)
  }
  return withRouteDeadline(timeoutMs, signal, (waiter) =>
    independent({
      signal: waiter,
      deadline: performance.now() + timeoutMs,
      open: (endpoint, abort) => read({ ...connection, endpoint, directRoute: undefined }, abort)
    })
  )
}

export class DesktopDirectRoutes {
  readonly connection: PairedRuntimeConnection
  private readonly independent = new IndependentDesktopRoutes()
  private current?: Controller
  private loading?: Promise<Controller>
  private choosing?: Promise<RuntimeHostStatusResponse>
  private lastEndpoint?: string
  private quick = true
  private retired = false

  constructor(
    readonly root: string,
    private readonly env: KnownRuntimeEnvironment,
    private readonly raw: PairedRuntimeConnection,
    public binding: string
  ) {
    this.connection = {
      ...raw,
      directRoute: {
        endpoint: () => this.current?.endpoint() ?? raw.endpoint,
        independent: async (dial) => {
          const routes = await waitForPromiseWithSignal(this.controller(), dial.signal)
          while (routes.pendingWrite) {
            await waitForPromiseWithSignal(routes.pendingWrite, dial.signal)
          }
          this.assertLive()
          return this.independent.connect(raw, routes, dial)
        },
        prepare: async (signal) => {
          const routes = await this.controller()
          this.assertLive()
          if (!routes.activeId && routes.prefs.routes.length > 1) {
            const response = await this.status(signal)
            if (!response.ok) {
              throw new RemoteRuntimeClientError(response.error.code, response.error.message)
            }
          }
        },
        disconnected: () => {
          this.current?.disconnected()
        },
        connected: () => {
          const routes = this.current
          if (routes && !routes.activeId) {
            routes.connected(routes.prefs.pinnedId ?? routes.prefs.routes[0]!.id)
          }
          this.lastEndpoint = routes?.endpoint()
          this.refresh()
        }
      }
    }
  }

  private assertLive(): void {
    if (this.retired || isRuntimeEnvironmentManuallyDisconnected(this.env.id)) {
      throw new RouteError('cancelled')
    }
  }

  controller(): Promise<Controller> {
    return (this.loading ??= this.load().catch((error) => {
      this.loading = undefined
      throw error
    }))
  }

  private async load(): Promise<Controller> {
    const { root, env, raw } = this
    const saved = await runtimeEnvironmentRoutes(root, env.id, this.binding)
    if (this.retired) {
      throw new RouteError('cancelled')
    }
    this.current = new DirectRouteController(
      raw.endpoint,
      routePreferences(raw.endpoint, saved && saved !== 'conflict' ? saved : undefined),
      {
        probe: (endpoint, timeout, signal) => {
          this.assertLive()
          return probeDesktopRoute(raw, endpoint, timeout, signal)
        },
        discover: (signal) => {
          this.assertLive()
          return discoverDesktopRoutes(this.connection, signal)
        },
        save: async (prefs, paired, expectedRevision) => {
          const replacement = paired === this.current?.paired ? undefined : paired
          const saved = await runtimeEnvironmentRoutes(root, env.id, this.binding, {
            expectedRevision,
            prefs,
            replacement
          })
          if (saved === 'conflict') {
            if (owners.get(env.id) === this) {
              releaseDesktopRoutes(env.id)
            }
            throw new RouteError('conflict')
          }
          this.independent.retain(prefs, paired)
          if (replacement) {
            this.binding = environmentRouteBinding(env, replacement)
          }
        },
        changed: () => {
          if (!this.retired) {
            getRuntimeDesktopSurface().sendToRenderers?.(
              'runtimeEnvironments:routesChanged',
              env.id
            )
          }
        },
        switched: (endpoint) => {
          this.lastEndpoint = endpoint
          this.closeRequestSocket()
          sharedControlConnections.get(env.id)?.connection.switchDirectRoute()
        }
      }
    )
    return this.current
  }

  private closeRequestSocket(): void {
    const cached = requestConnections.get(this.env.id)
    requestConnections.delete(this.env.id)
    cached?.connection.close()
  }

  /** A short-lived caller can stop waiting without making other waiters start at the first address. */
  async status(signal?: AbortSignal): Promise<RuntimeHostStatusResponse> {
    const routes = await this.controller()
    this.assertLive()
    this.choosing ??= this.choose(routes).finally(() => {
      this.choosing = undefined
    })
    return waitForPromiseWithSignal(this.choosing, signal)
  }

  private async choose(routes: Controller): Promise<RuntimeHostStatusResponse> {
    try {
      const response = await routes.select(this.quick)
      this.assertLive()
      this.quick = true
      // A lost control socket clears activeId, but independent request sockets can still be live.
      if (routes.endpoint() !== (this.lastEndpoint ?? this.raw.endpoint)) {
        this.closeRequestSocket()
      }
      this.lastEndpoint = routes.endpoint()
      this.refresh()
      return response
    } catch (error) {
      if (error instanceof DirectProbeFailure) {
        routes.disconnected()
        this.quick = false
        return error.failure
      }
      throw error
    }
  }

  private refresh(): void {
    void this.current?.refresh().catch(() => {})
  }

  resume(): void {
    this.quick = true
    if (this.current?.activeId && !isRuntimeEnvironmentManuallyDisconnected(this.env.id)) {
      this.refresh()
      void this.current.considerReturn()
    }
  }

  dispose(): void {
    this.retired = true
    this.independent.dispose()
    this.current?.dispose()
  }
}
