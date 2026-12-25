// Provider failures affect only their owner/provider cache entry, never Orca storage health.

import type { ExternalAutomationManager } from '../../../shared/automations/external/external-automation'
import { isExternalAutomationProbeCancelled } from './external-automation-probe-scheduler'
import { ellipsizeCodeUnits } from '../../../shared/text/surrogate-safe-text-slice'

export type ExternalAutomationManagerCacheKey = {
  ownerKey: string
  provider: string
}

export type ExternalAutomationManagerCacheEntry = {
  /** Null when no manager is configured or the probe failed; inspect error. */
  manager: ExternalAutomationManager | null
  error: string | null
  updatedAt: number
}

const DEFAULT_CACHE_TTL_MS = 30_000
const MAX_CACHED_ERROR_LENGTH = 300
export const MAX_EXTERNAL_AUTOMATION_MANAGER_CACHE_ENTRIES = 512

/** Keep bounded error messages, without retaining arbitrary provider payloads. */
export function describeExternalManagerFailure(error: unknown): string {
  const message = error instanceof Error ? error.message.trim() : ''
  if (!message) {
    return 'External automation manager could not be read.'
  }
  return ellipsizeCodeUnits(message, MAX_CACHED_ERROR_LENGTH)
}

export function externalAutomationManagerCacheKey(key: ExternalAutomationManagerCacheKey): string {
  // ownerKey already escapes separators.
  return `${key.ownerKey}|${key.provider}`
}

export class ExternalAutomationManagerCache {
  private readonly entries = new Map<string, ExternalAutomationManagerCacheEntry>()
  /** Bumped per invalidation so reads that began earlier cannot repopulate the owner. */
  private readonly ownerGenerations = new Map<string, number>()
  /**
   * Bumped per explicit refresh so a probe begun before it can neither answer later reads nor repopulate the entry.
   * Dropped once no probe for the key is in flight: nothing older is left to compare against it.
   */
  private readonly refreshEpochs = new Map<string, number>()
  private readonly probesInFlight = new Map<string, number>()
  private readonly ttlMs: number
  private readonly now: () => number

  constructor(options?: { ttlMs?: number; now?: () => number }) {
    this.ttlMs = Math.max(0, options?.ttlMs ?? DEFAULT_CACHE_TTL_MS)
    this.now = options?.now ?? Date.now
  }

  get size(): number {
    return this.entries.size
  }

  read(key: ExternalAutomationManagerCacheKey): ExternalAutomationManagerCacheEntry | null {
    this.pruneExpired()
    const entry = this.entries.get(externalAutomationManagerCacheKey(key))
    if (!entry) {
      return null
    }
    return this.now() - entry.updatedAt <= this.ttlMs ? entry : null
  }

  invalidateOwner(ownerKey: string): void {
    this.ownerGenerations.set(ownerKey, this.ownerGeneration(ownerKey) + 1)
    for (const key of this.entries.keys()) {
      if (key.startsWith(`${ownerKey}|`)) {
        this.entries.delete(key)
      }
    }
  }

  private ownerGeneration(ownerKey: string): number {
    return this.ownerGenerations.get(ownerKey) ?? 0
  }

  private refreshEpoch(cacheKey: string): number {
    return this.refreshEpochs.get(cacheKey) ?? 0
  }

  /** Cancellation propagates without replacing the previous cache entry. */
  async resolve(
    key: ExternalAutomationManagerCacheKey,
    /** Probes sharing an owner generation and refresh epoch may share one run; key them by both. */
    load: (
      ownerGeneration: number,
      refreshEpoch: number
    ) => Promise<ExternalAutomationManager | null>,
    options?: { refresh?: boolean }
  ): Promise<ExternalAutomationManagerCacheEntry> {
    const cacheKey = externalAutomationManagerCacheKey(key)
    if (options?.refresh) {
      // Later plain reads then miss the cache and join this refresh's probe instead of an older one.
      this.refreshEpochs.set(cacheKey, this.refreshEpoch(cacheKey) + 1)
      this.entries.delete(cacheKey)
    } else {
      const cached = this.read(key)
      if (cached) {
        return cached
      }
    }
    const generation = this.ownerGeneration(key.ownerKey)
    const epoch = this.refreshEpoch(cacheKey)
    this.probesInFlight.set(cacheKey, (this.probesInFlight.get(cacheKey) ?? 0) + 1)
    let entry: ExternalAutomationManagerCacheEntry
    try {
      try {
        entry = { manager: await load(generation, epoch), error: null, updatedAt: this.now() }
      } catch (error) {
        if (isExternalAutomationProbeCancelled(error)) {
          throw error
        }
        entry = {
          manager: null,
          error: describeExternalManagerFailure(error),
          updatedAt: this.now()
        }
      }
      return generation === this.ownerGeneration(key.ownerKey) &&
        epoch === this.refreshEpoch(cacheKey)
        ? this.store(key, entry)
        : entry
    } finally {
      this.releaseProbe(cacheKey)
    }
  }

  get trackedRefreshEpochs(): number {
    return this.refreshEpochs.size
  }

  private releaseProbe(cacheKey: string): void {
    const remaining = (this.probesInFlight.get(cacheKey) ?? 1) - 1
    if (remaining > 0) {
      this.probesInFlight.set(cacheKey, remaining)
      return
    }
    this.probesInFlight.delete(cacheKey)
    this.refreshEpochs.delete(cacheKey)
  }

  private store(
    key: ExternalAutomationManagerCacheKey,
    entry: ExternalAutomationManagerCacheEntry
  ): ExternalAutomationManagerCacheEntry {
    this.pruneExpired()
    const cacheKey = externalAutomationManagerCacheKey(key)
    this.entries.delete(cacheKey)
    this.entries.set(cacheKey, entry)
    while (this.entries.size > MAX_EXTERNAL_AUTOMATION_MANAGER_CACHE_ENTRIES) {
      const oldest = this.entries.keys().next()
      if (oldest.done || oldest.value === cacheKey) {
        break
      }
      this.entries.delete(oldest.value)
    }
    return entry
  }

  private pruneExpired(): void {
    const now = this.now()
    for (const [key, entry] of this.entries) {
      if (now - entry.updatedAt > this.ttlMs) {
        this.entries.delete(key)
      }
    }
  }
}
