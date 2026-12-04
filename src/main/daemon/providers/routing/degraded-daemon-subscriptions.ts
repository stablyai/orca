import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import type { PtyDataEvent } from '../../../providers/pty/events'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { combineUnsubscribes } from './combine-unsubscribes'
import { DaemonDrainedLegacyRetirement } from './daemon-router-drained-legacy'
import type { DegradedDaemonOwnerRecovery } from './degraded-daemon-owner-recovery'

type ExitEvent = Parameters<Parameters<IPtyProvider['onExit']>[0]>[0]

/** Coordinates per-provider subscriptions and drained legacy daemon retirement for DegradedDaemonPtyProvider. */
export class DegradedDaemonSubscriptions {
  private readonly providerUnsubscribers = new Map<IPtyProvider, (() => void)[]>()
  private readonly trackedUnsubscribers: (() => void)[] = []
  private readonly drainedLegacy: DaemonDrainedLegacyRetirement
  private spawnInFlight = 0

  constructor(
    current: DaemonPtyAdapter,
    private readonly legacy: DaemonPtyAdapter[],
    fallback: IPtyProvider,
    sessionProviders: ReadonlyMap<string, IPtyProvider>,
    private readonly ownerRecovery: DegradedDaemonOwnerRecovery,
    callbacks: {
      onData: (payload: PtyDataEvent) => void
      onExit: (payload: ExitEvent) => void
    }
  ) {
    const getSpawnInFlight = (): number => this.spawnInFlight
    this.drainedLegacy = new DaemonDrainedLegacyRetirement(
      current,
      legacy,
      sessionProviders,
      {
        get spawnInFlight() {
          return getSpawnInFlight()
        },
        admissionClosed: false
      },
      (adapter) => this.dropRetiredAdapter(adapter),
      true
    )
    const subscribeBase = (provider: IPtyProvider, adapter?: DaemonPtyAdapter): (() => void)[] => [
      provider.onData((payload) => callbacks.onData(payload)),
      provider.onExit((payload) => {
        ownerRecovery.forgetRoute(payload.id, provider)
        if (adapter && adapter !== current && this.legacy.includes(adapter)) {
          this.drainedLegacy.noteLegacySessionExited(adapter)
        }
        callbacks.onExit(payload)
      })
    ]
    this.providerUnsubscribers.set(fallback, subscribeBase(fallback))
    for (const adapter of [current, ...legacy]) {
      const unsubscribers = subscribeBase(adapter, adapter)
      if (typeof adapter.onDaemonIdentityChanged === 'function') {
        unsubscribers.push(
          adapter.onDaemonIdentityChanged(() => ownerRecovery.invalidateAdapter(adapter))
        )
      }
      this.providerUnsubscribers.set(adapter, unsubscribers)
    }
  }

  async discoverSessions(): Promise<void> {
    this.drainedLegacy.dropAlreadyRetired()
    await this.ownerRecovery.discoverRoutes()
    this.drainedLegacy.dropAlreadyRetired()
    this.drainedLegacy.retireAll()
  }

  async runSpawn<T>(spawn: () => Promise<T>): Promise<T> {
    this.spawnInFlight++
    try {
      return await spawn()
    } finally {
      this.spawnInFlight--
      if (this.spawnInFlight === 0) {
        this.drainedLegacy.noteSpawnsDrained()
      }
    }
  }

  noteSessionShutdown(owner: IPtyProvider, keepHistory: boolean | undefined): void {
    if (keepHistory) {
      return
    }
    const legacyAdapter = this.legacy.find((candidate) => candidate === owner)
    if (legacyAdapter) {
      this.drainedLegacy.noteLegacySessionExited(legacyAdapter)
    }
  }

  async reconcileOnStartup(
    validWorktreeIds: Set<string>
  ): Promise<{ alive: string[]; killed: string[] }> {
    this.drainedLegacy.dropAlreadyRetired()
    const result = await this.ownerRecovery.reconcileOnStartup(validWorktreeIds)
    this.drainedLegacy.retireAll()
    return result
  }

  track(unsubscribe: () => void): () => void {
    const tracked = (): void => {
      const idx = this.trackedUnsubscribers.indexOf(tracked)
      if (idx === -1) {
        return
      }
      this.trackedUnsubscribers.splice(idx, 1)
      unsubscribe()
    }
    this.trackedUnsubscribers.push(tracked)
    return tracked
  }

  dispose(): void {
    this.drainedLegacy.dispose()
    for (const unsubscribers of this.providerUnsubscribers.values()) {
      combineUnsubscribes(unsubscribers)()
    }
    this.providerUnsubscribers.clear()
    combineUnsubscribes([...this.trackedUnsubscribers])()
    this.trackedUnsubscribers.length = 0
  }

  private dropRetiredAdapter(adapter: DaemonPtyAdapter): void {
    const unsubscribers = this.providerUnsubscribers.get(adapter)
    if (unsubscribers) {
      this.providerUnsubscribers.delete(adapter)
      combineUnsubscribes(unsubscribers)()
    }
    this.ownerRecovery.dropDaemonAdapter(adapter)
  }
}
