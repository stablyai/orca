import type { BrowserHostLeaseAuthority } from '#shared/browser/client-hosting/browser-client-host-protocol'
import type { BrowserNetworkExecutionHost } from '#shared/browser/client-hosting/browser-network-execution-host'
import type { BrowserClientPageNetworkRoute } from './browser-client-page-network-route'
import {
  sameBrowserRouteProxyEndpoint,
  assertBrowserRouteProxyEndpoint,
  type BrowserRouteProxy,
  type BrowserRouteViewer
} from '../../routing/sessions/browser-route-session-policy'
import {
  assertBrowserClientNetworkRouteAddress,
  type BrowserClientNetworkRouteAddress
} from './browser-client-network-route-address'
import { reconnectBrowserClientNetworkRoutes } from './browser-client-network-route-recovery'
import {
  browserNetworkExecutionHostStorageIdentity,
  legacyBrowserNetworkExecutionHostStorageIdentity
} from '../../routing/identity/browser-execution-host-storage-identity'
import { createRouteRetirement, waitForRoute } from './browser-client-network-route-settlement'
import { resolveBrowserHostReconnectDelay } from '../../client-hosts/leases/browser-host-lease-reconnect-delay'
import { parseBrowserNetworkExecutionHostKey } from '#shared/browser/client-hosting/browser-network-execution-host'

export type BrowserClientNetworkRoute = {
  start(): Promise<BrowserClientNetworkRouteAddress>
  reconnect(): Promise<BrowserClientNetworkRouteAddress>
  suspend(error?: Error): void
  close(error?: Error): Promise<void>
}

type BrowserClientNetworkRouteRegistryOptions = {
  authority: BrowserHostLeaseAuthority
  /** Durable machine identity; process runtime IDs must not name storage. */
  authorityStorageKey: string
  /** Whose computer the authority is: decides what its pages send through it. */
  viewer: BrowserRouteViewer
  applyProxy?(proxy: BrowserRouteProxy): Promise<void>
  reconnectGraceMs?: number
  reconnectRetryDelayMs?: number
  createRoute(
    executionHost: BrowserNetworkExecutionHost,
    authority: BrowserHostLeaseAuthority
  ): BrowserClientNetworkRoute
}

type RetainedRoute = {
  key: string
  route: BrowserClientNetworkRoute
  references: number
  proxy?: BrowserRouteProxy
  retargeting?: Promise<void> | 'retry'
  /** Set while teardown runs; cleared only when the teardown outcome is unknown. */
  closing?: Promise<void>
}

export class BrowserClientNetworkRouteRegistry {
  private readonly routes = new Map<string, RetainedRoute>()
  private closePromise: Promise<void> | null = null
  private recoveryGeneration = 0
  private recovery: { generation: number; abort: AbortController; promise: Promise<void> } | null =
    null
  private retirement: ReturnType<typeof createRouteRetirement> | null = null
  private readonly reconnectGraceMs: number
  private readonly reconnectRetryDelayMs: number
  private suspended = false
  private closed = false

  constructor(private readonly options: BrowserClientNetworkRouteRegistryOptions) {
    this.reconnectGraceMs = resolveBrowserHostReconnectDelay(options.reconnectGraceMs, 15_000)
    this.reconnectRetryDelayMs = resolveBrowserHostReconnectDelay(options.reconnectRetryDelayMs)
  }

  async retain(key: string, signal: AbortSignal): Promise<BrowserClientPageNetworkRoute> {
    this.assertAdmission(signal)
    const executionHost = parseBrowserNetworkExecutionHostKey(key)
    if (
      (executionHost.kind === 'native' || executionHost.kind === 'wsl') &&
      executionHost.runtimeId !== this.options.authority.authorityRuntimeId
    ) {
      throw new Error('browser_client_network_route_authority_mismatch')
    }
    await this.settleClosingRoute(key, signal)
    let retained = this.routes.get(key)
    const existing = retained !== undefined
    if (!retained) {
      retained = {
        key,
        route: this.options.createRoute(executionHost, this.options.authority),
        references: 0
      }
      this.routes.set(key, retained)
    }
    retained.references += 1
    try {
      const address = await waitForRoute(
        existing ? retained.route.reconnect() : retained.route.start(),
        signal
      )
      this.assertAdmission(signal)
      const update = this.applyAddress(retained, address)
      if (update) {
        await waitForRoute(update, signal)
        this.assertAdmission(signal)
      }
      let released = false
      return {
        key,
        // Storage identity must outlive the route key’s per-boot generation.
        executionHostIdentity: browserNetworkExecutionHostStorageIdentity(
          executionHost,
          this.options.authorityStorageKey
        ),
        legacyExecutionHostIdentity:
          legacyBrowserNetworkExecutionHostStorageIdentity(executionHost),
        proxy: retained.proxy!,
        viewer: this.options.viewer,
        release: async () => {
          if (released) {
            return
          }
          released = true
          await this.release(retained)
        }
      }
    } catch (error) {
      await this.releaseAfterFailedRetain(retained, error)
      throw error
    }
  }

  close(error = new Error('Browser client network route registry is closed')): Promise<void> {
    this.closed = true
    this.recovery?.abort.abort()
    this.recovery = null
    this.closePromise ??= this.closeRoutes(error)
    return this.closePromise
  }

  retire(error = new Error('Browser client network route registry is retired')): Promise<void> {
    if (this.closed) {
      return this.closePromise ?? Promise.resolve()
    }
    const retirement = (this.retirement ??= createRouteRetirement())
    if (!this.suspended) {
      try {
        this.suspend(error)
      } catch (suspensionError) {
        retirement.reject(suspensionError)
        throw suspensionError
      }
    }
    this.settleRetirement()
    return retirement.promise
  }

  suspend(error = new Error('Browser client network routes suspended')): void {
    if (this.closed) {
      return
    }
    this.suspended = true
    this.recovery?.abort.abort()
    this.recovery = null
    this.recoveryGeneration += 1
    const failures: unknown[] = []
    for (const retained of this.routes.values()) {
      try {
        retained.route.suspend(error)
      } catch (failure) {
        failures.push(failure)
      }
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, 'Browser client network route suspension failed')
    }
  }

  reconnect(): Promise<void> {
    if (this.closed) {
      return Promise.reject(new Error('browser_client_network_route_registry_closed'))
    }
    if (this.retirement) {
      return Promise.reject(new Error('browser_client_network_route_registry_retired'))
    }
    if (!this.suspended) {
      return Promise.resolve()
    }
    const existing = this.recovery
    if (existing?.generation === this.recoveryGeneration) {
      return existing.promise
    }
    const generation = this.recoveryGeneration
    const abort = new AbortController()
    const recovering = this.reconnectRoutes(generation, abort.signal).finally(() => {
      if (this.recovery?.promise === recovering) {
        this.recovery = null
      }
    })
    this.recovery = { generation, abort, promise: recovering }
    return recovering
  }

  private async reconnectRoutes(generation: number, signal: AbortSignal): Promise<void> {
    const retained = [...this.routes.values()]
    const addresses = await reconnectBrowserClientNetworkRoutes({
      routes: retained,
      signal,
      graceMs: this.reconnectGraceMs,
      retryDelayMs: this.reconnectRetryDelayMs,
      browserHostClientId: this.options.authority.browserHostClientId
    })
    if (this.closed || this.recoveryGeneration !== generation) {
      return
    }
    const updates: Promise<void>[] = []
    for (const [index, address] of addresses.entries()) {
      const entry = retained[index]!
      if (entry.closing || this.routes.get(entry.key) !== entry) {
        continue
      }
      const update = this.applyAddress(entry, address)
      if (update) {
        updates.push(update)
      }
    }
    if (updates.length) {
      await Promise.all(updates)
    }
    if (!this.closed && this.recoveryGeneration === generation) {
      this.suspended = false
    }
  }

  private applyAddress(
    entry: RetainedRoute,
    address: BrowserClientNetworkRouteAddress
  ): Promise<void> | undefined {
    assertBrowserClientNetworkRouteAddress(address)
    if (!entry.proxy) {
      if (address.certificate !== undefined) {
        assertBrowserRouteProxyEndpoint(address)
      }
      entry.proxy = { current: address }
      return
    }
    const { proxy } = entry
    const changed = !sameBrowserRouteProxyEndpoint(proxy.current, address)
    if (!changed && entry.retargeting !== 'retry') {
      return entry.retargeting
    }
    if (!proxy.current.certificate || !address.certificate || !this.options.applyProxy) {
      throw new Error('browser_client_network_route_address_changed')
    }
    assertBrowserRouteProxyEndpoint(address)
    if (changed) {
      proxy.current = address
    }
    const update = this.options.applyProxy(proxy).then(
      () => {
        if (entry.retargeting === update) {
          entry.retargeting = undefined
        }
      },
      (error: unknown) => {
        if (entry.retargeting === update) {
          entry.retargeting = 'retry'
        }
        throw error
      }
    )
    entry.retargeting = update
    return update
  }

  private assertAdmission(signal: AbortSignal): void {
    if (this.closed) {
      throw new Error('browser_client_network_route_registry_closed')
    }
    if (this.retirement) {
      throw new Error('browser_client_network_route_registry_retired')
    }
    if (this.suspended) {
      throw new Error('browser_client_network_route_registry_suspended')
    }
    if (signal.aborted) {
      throw new Error('browser_client_network_route_aborted')
    }
  }

  /** Retain must wait for teardown; closing routes cannot be revived. */
  private async settleClosingRoute(key: string, signal: AbortSignal): Promise<void> {
    let closing = this.routes.get(key)?.closing
    while (closing) {
      await waitForRoute(closing, signal)
      this.assertAdmission(signal)
      closing = this.routes.get(key)?.closing
    }
  }

  private async release(retained: RetainedRoute): Promise<void> {
    if (retained.references < 1) {
      return
    }
    retained.references -= 1
    if (retained.references !== 0 || this.routes.get(retained.key) !== retained) {
      return
    }
    const closing = retained.route.close()
    retained.closing = closing
    try {
      await closing
    } catch (error) {
      // Keep failed teardowns indexed so their route key stays fenced.
      retained.closing = undefined
      throw error
    }
    if (this.routes.get(retained.key) === retained) {
      this.routes.delete(retained.key)
    }
    this.settleRetirement()
  }

  private async releaseAfterFailedRetain(retained: RetainedRoute, error: unknown): Promise<void> {
    try {
      await this.release(retained)
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        error instanceof Error ? error.message : 'browser_client_network_route_retain_failed'
      )
    }
  }

  private async closeRoutes(error: Error): Promise<void> {
    const retained = [...this.routes.values()]
    this.routes.clear()
    const results = await Promise.allSettled(retained.map((entry) => entry.route.close(error)))
    const failures = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : []
    )
    if (failures.length > 0) {
      this.retirement?.reject(
        new AggregateError(failures, 'Browser client network route cleanup failed')
      )
      throw new AggregateError(failures, 'Browser client network route cleanup failed')
    }
    this.settleRetirement()
  }

  private settleRetirement(): void {
    if (this.retirement && this.routes.size === 0) {
      this.retirement.resolve()
    }
  }
}
