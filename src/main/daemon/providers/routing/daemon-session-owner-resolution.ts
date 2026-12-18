import {
  indexDaemonOwnerInventory,
  resolveDaemonInventoryOwner,
  resolveDaemonInventoryTerminationOwner,
  selectListedDaemonProcesses,
  type OwnerInventory,
  readDaemonOwnerInventory,
  withinInventoryDeadline
} from './daemon-session-owner-inventory'
import type {
  IPtyProvider,
  PtySpawnOptions,
  PtyRoute
} from '../../../providers/pty/provider-contract'
import type { PtyProcessInfo } from '../../../providers/pty/process-info'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import { TerminalSessionOwnerUnverifiedError } from '../../protocol/daemon-errors'
import { spawnDaemonAttachOnly } from './daemon-session-owner-attach'
import { resolveDaemonSessionOwnerForAttach } from './daemon-session-owner-attach-lookup'
import { probeDaemonSessionOwner } from './daemon-session-owner-liveness'

export type DaemonSessionOwnerResolution<T extends IPtyProvider> =
  | { kind: 'owner'; provider: T }
  | { kind: 'absent' }
  | { kind: 'unknown' }

const OWNER_RESOLUTION_TIMEOUT_MS = 2_000
const OWNER_INVENTORY_CACHE_MS = 1_000

export class DaemonSessionOwnerResolver<T extends IPtyProvider> {
  private inventoryInFlight: Promise<OwnerInventory<T>> | null = null
  private cachedInventory: { value: OwnerInventory<T>; expiresAt: number } | null = null
  private readonly failedProviderCooldowns = new Map<T, number>()
  private readonly uniqueOwners = new Map<string, T>()
  private readonly recordedRoutes = new Map<string, PtyRoute>()
  private readonly routeIncarnations = new Map<string, string | undefined>()
  private epoch = 0

  private readonly providers: T[]

  constructor(
    providers: readonly T[],
    private readonly routes: Map<string, IPtyProvider>,
    private readonly isProviderProvenGone?: (provider: T, error: unknown) => boolean
  ) {
    this.providers = [...providers]
  }

  // Proven-gone providers contribute no rows, so removing them leaves in-flight inventories valid.
  private forgetProvider(provider: T): void {
    const index = this.providers.indexOf(provider)
    if (index !== -1) {
      this.providers.splice(index, 1)
    }
    this.failedProviderCooldowns.delete(provider)
    this.forgetRoutesOf(provider)
  }

  /** Remove a retired or chat-only legacy provider; chat-only drops keep an in-flight inventory valid. */
  dropProvider(provider: T, preserveInFlight = false): void {
    this.forgetProvider(provider)
    this.cachedInventory = null
    if (!preserveInFlight) {
      this.invalidateInventory()
    }
  }

  private forgetRoutesOf(provider: T): void {
    for (const [sessionId, routed] of this.routes) {
      if (routed === provider) {
        this.removeRoute(sessionId)
      }
    }
  }

  invalidateProvider(provider: T): void {
    this.invalidateInventory()
    this.forgetRoutesOf(provider)
    this.failedProviderCooldowns.clear()
    // Another resolver may already have removed this provider's shared routes.
    for (const sessionId of this.routeIncarnations.keys()) {
      if (!this.routes.has(sessionId)) {
        this.routeIncarnations.delete(sessionId)
      }
    }
  }

  async spawnAttachOnly(opts: PtySpawnOptions & { sessionId: string }): Promise<PtySpawnResult> {
    return spawnDaemonAttachOnly(opts, this.providers, this.routes, this.routeIncarnations, this)
  }

  probe(sessionId: string): Promise<boolean | null> {
    return probeDaemonSessionOwner({
      sessionId,
      providers: this.providers,
      routes: this.routes,
      removeRoute: (id) => this.removeRoute(id),
      inventory: () => this.inventory(false),
      currentEpoch: () => this.epoch
    })
  }

  async resolve(
    sessionId: string,
    expectedIncarnationId?: string,
    authoritative = false
  ): Promise<DaemonSessionOwnerResolution<T>> {
    const inventory = await this.inventory()
    if (inventory.epoch !== this.epoch) {
      return { kind: 'unknown' }
    }
    return this.resolveInventory(inventory, sessionId, expectedIncarnationId, authoritative)
  }

  resolveForAttach(opts: PtySpawnOptions & { sessionId: string }) {
    return resolveDaemonSessionOwnerForAttach(opts, {
      timeoutMs: OWNER_RESOLUTION_TIMEOUT_MS,
      inventory: () => this.inventory(),
      currentEpoch: () => this.epoch,
      resolveInventory: (...args) => this.resolveInventory(...args)
    })
  }

  private resolveInventory(
    inventory: OwnerInventory<T>,
    sessionId: string,
    expectedIncarnationId: string | undefined,
    expectedIncarnationIsAuthoritative: boolean
  ): DaemonSessionOwnerResolution<T> {
    const resolution = resolveDaemonInventoryOwner(
      inventory,
      sessionId,
      this.providers.length > 0,
      (id, provider, incarnationId) => this.setRoute(id, provider, incarnationId),
      expectedIncarnationId,
      expectedIncarnationIsAuthoritative
    )
    if (
      (!inventory.complete || resolution.kind === 'unknown') &&
      this.cachedInventory?.value !== inventory
    ) {
      this.cachedInventory = {
        value: inventory,
        expiresAt: Date.now() + OWNER_INVENTORY_CACHE_MS
      }
    }
    return resolution
  }

  resolveTermination = async (sessionId: string, incarnationId: string, deadlineMs?: number) => {
    const routed = this.providers.find((provider) => provider === this.routes.get(sessionId))
    if (routed && this.routeIncarnations.get(sessionId) === incarnationId) {
      return { kind: 'owner' as const, provider: routed }
    }
    // Another session's cached inventory cannot prove this one exited.
    const pending = this.inventory(false, { deadlineMs })
    const inventory = await withinInventoryDeadline(pending, deadlineMs)
    if (inventory.epoch !== this.epoch) {
      return { kind: 'unknown' as const }
    }
    return resolveDaemonInventoryTerminationOwner(
      inventory,
      sessionId,
      this.providers.length > 0,
      (id, provider, incarnationId) => this.setRoute(id, provider, incarnationId),
      incarnationId
    )
  }

  async discoverRoutes(): Promise<void> {
    // Explicit discovery supersedes pending observations; ordinary readers share them.
    this.invalidateInventory()
    await this.inventory(false, undefined, false, true)
    this.failedProviderCooldowns.clear()
    this.cachedInventory = null
  }

  async listProcesses(
    opts?: Parameters<IPtyProvider['listProcesses']>[0]
  ): Promise<PtyProcessInfo[]> {
    const pending = this.inventory(false, opts, true)
    const inventory = await withinInventoryDeadline(pending, opts?.deadlineMs)
    // A provider failure outranks staleness, so callers that re-read stale listings don't repeat it.
    if (inventory.failure) {
      throw inventory.failure.error
    }
    if (inventory.epoch !== this.epoch) {
      throw new TerminalSessionOwnerUnverifiedError('stale inventory')
    }
    return selectListedDaemonProcesses(inventory, this.routes, this.routeIncarnations, opts)
  }

  recordRoute(sessionId: string, provider: T, incarnationId?: string): void {
    if (incarnationId) {
      this.recordedRoutes.set(sessionId, { provider, incarnationId })
    } else {
      this.recordedRoutes.delete(sessionId)
    }
    if (
      incarnationId &&
      this.routes.get(sessionId) === provider &&
      this.routeIncarnations.get(sessionId) === incarnationId
    ) {
      return
    }
    this.invalidateInventory()
    this.setRoute(sessionId, provider, incarnationId)
  }

  supportsGracefulFencedShutdown(id: string, incarnation?: string): boolean | null {
    const route = this.getVerifiedRoute(id)
    if (route && (!incarnation || this.getRouteIncarnation(id) === incarnation)) {
      return route.supportsGracefulFencedShutdown
        ? route.supportsGracefulFencedShutdown(id, incarnation)
        : true
    }
    return (
      this.providers.every(
        (provider) =>
          !provider.supportsGracefulFencedShutdown ||
          provider.supportsGracefulFencedShutdown(id, incarnation)
      ) || null
    )
  }

  getInputRoute(sessionId: string) {
    const provider = this.getVerifiedRoute(sessionId)
    // An exact owner resolved for a fenced stop cannot authorize unrelated ID-only input.
    return provider &&
      (this.uniqueOwners.get(sessionId) === provider || provider.hasPty?.(sessionId))
      ? provider
      : undefined
  }

  getRouteIncarnation = (sessionId: string): string | undefined =>
    this.routeIncarnations.get(sessionId)
  getVerifiedRoute = (sessionId: string): IPtyProvider | undefined =>
    this.routeIncarnations.has(sessionId) ? this.routes.get(sessionId) : undefined

  hasProvenWslPty(sessionId: string, expectedIncarnationId?: string): boolean {
    const incarnation = this.getRouteIncarnation(sessionId)
    return (
      (expectedIncarnationId === undefined ||
        incarnation === undefined ||
        expectedIncarnationId === incarnation) &&
      this.getVerifiedRoute(sessionId)?.hasProvenWslPty?.(
        sessionId,
        expectedIncarnationId ?? incarnation
      ) === true
    )
  }

  private setRoute(sessionId: string, provider: T, incarnationId?: string): void {
    this.routes.set(sessionId, provider)
    this.routeIncarnations.set(sessionId, incarnationId)
  }

  forgetRoute(sessionId: string, provider?: T): void {
    if (provider && this.routes.get(sessionId) !== provider) {
      return
    }
    this.invalidateInventory()
    this.removeRoute(sessionId)
  }

  private removeRoute(sessionId: string): void {
    this.uniqueOwners.delete(sessionId)
    this.recordedRoutes.delete(sessionId)
    this.routes.delete(sessionId)
    this.routeIncarnations.delete(sessionId)
  }

  private invalidateInventory(): void {
    this.epoch += 1
    this.inventoryInFlight = null
    this.cachedInventory = null
  }

  private inventory(
    allowCached = true,
    opts?: Parameters<IPtyProvider['listProcesses']>[0],
    retryFailedProviders = false,
    replaceEstablishedRoutes = false
  ): Promise<OwnerInventory<T>> {
    if (this.inventoryInFlight) {
      return this.inventoryInFlight
    }
    if (
      allowCached &&
      this.cachedInventory?.value.epoch === this.epoch &&
      this.cachedInventory.expiresAt > Date.now()
    ) {
      return Promise.resolve(this.cachedInventory.value)
    }
    this.cachedInventory = null
    // A restore can join diagnostics, so every shared acquisition keeps the restore budget.
    const deadlineMs = Math.min(
      opts?.deadlineMs ?? Infinity,
      Date.now() + OWNER_RESOLUTION_TIMEOUT_MS
    )
    const epoch = this.epoch
    const inventory = readDaemonOwnerInventory({
      providers: this.providers,
      deadlineMs,
      retryFailedProviders,
      cooldowns: this.failedProviderCooldowns,
      isCurrent: () => epoch === this.epoch,
      isGone: this.isProviderProvenGone,
      forget: (provider) => this.forgetProvider(provider)
    })
      .then((entries) =>
        indexDaemonOwnerInventory(
          entries.filter(({ provider }) => this.providers.includes(provider)),
          epoch,
          this.epoch,
          this.routes,
          this.routeIncarnations,
          this.uniqueOwners,
          this.recordedRoutes,
          replaceEstablishedRoutes
        )
      )
      .finally(() => {
        if (this.inventoryInFlight === inventory) {
          this.inventoryInFlight = null
        }
      })
    this.inventoryInFlight = inventory
    return inventory
  }
}
