import type { ChildProcess } from 'node:child_process'
import type { AiVaultSearchStatus } from '#shared/ai-vault/search/ai-vault-search-types'
import { unavailableSessionSearchStatus } from '#shared/ai-vault/search/ai-vault-search-unavailable-status'
import type { AiVaultSessionSearchInit } from './session-scanner-service-protocol'

const MAX_DEFERRED_INVALIDATIONS = 4_096

type AiVaultSessionSearchStateTransition =
  | 'ignored'
  | 'active'
  | 'settled-changed'
  | 'settled-unchanged'

/**
 * Hold the child while search indexing has unfinished work, then allow idle retirement once a full
 * sweep settles so an idle app releases the scanner process completely and wakes it on demand or
 * on a low-frequency background reconcile interval.
 */
export class AiVaultServiceSessionSearchHold {
  private configured = false
  private enabled = false
  private settled = false
  private backgroundWake = false
  private epoch = 0
  private lastSettledGeneration: number | null = null
  private lastSettledStatus: AiVaultSearchStatus | null = null
  private reconcileTimer: NodeJS.Timeout | null = null

  get holdsChild(): boolean {
    return this.enabled && !this.settled
  }

  get isBackgroundWake(): boolean {
    return this.backgroundWake
  }

  noteInteractiveActivity(): void {
    this.backgroundWake = false
  }

  get cachedStatus(): AiVaultSearchStatus | null {
    if (!this.configured) {
      return null
    }
    if (!this.enabled) {
      return unavailableSessionSearchStatus()
    }
    return this.settled ? this.lastSettledStatus : null
  }

  cachedStatusForColdInit(
    readInit: () => AiVaultSessionSearchInit | null
  ): AiVaultSearchStatus | null {
    const cached = this.cachedStatus
    if (cached) {
      return cached
    }
    if (!this.configured) {
      const init = readInit()
      if (!init || !init.settings.enabled) {
        return unavailableSessionSearchStatus()
      }
    }
    return null
  }

  record(init: AiVaultSessionSearchInit, child: ChildProcess | null): boolean {
    this.configured = true
    this.enabled = init.settings.enabled
    this.settled = false
    this.backgroundWake = false
    this.lastSettledGeneration = null
    this.lastSettledStatus = null
    this.epoch += 1
    this.clearBackgroundReconcile()
    child?.send({ type: 'sessionSearch', init: { ...init, epoch: this.epoch } })
    return this.enabled
  }

  prepareInit(init: AiVaultSessionSearchInit | null): AiVaultSessionSearchInit | null {
    this.clearBackgroundReconcile()
    if (!init) {
      return null
    }
    this.configured = true
    this.enabled = init.settings.enabled
    this.settled = false
    this.lastSettledGeneration = null
    this.lastSettledStatus = null
    this.epoch += 1
    return { ...init, epoch: this.epoch }
  }

  onSearchState(
    idle: boolean,
    status: AiVaultSearchStatus,
    epoch: number,
    cacheStatus = true
  ): AiVaultSessionSearchStateTransition {
    if (epoch !== this.epoch) {
      return 'ignored'
    }
    this.settled = idle
    if (!idle) {
      this.lastSettledStatus = null
      return 'active'
    }
    const changed = this.lastSettledGeneration !== status.generation
    if (cacheStatus) {
      this.lastSettledGeneration = status.generation
      // Never cache a status whose enabled flag disagrees with the active setting.
      this.lastSettledStatus = this.enabled && status.enabled ? status : null
      return changed ? 'settled-changed' : 'settled-unchanged'
    }
    // Mark indexer idle for retirement without exposing unconfirmed status as cachedStatus.
    this.lastSettledStatus = null
    return 'settled-unchanged'
  }

  onFault(): void {
    this.epoch += 1
    this.settled = false
    this.backgroundWake = false
    this.lastSettledGeneration = null
    this.lastSettledStatus = null
    this.clearBackgroundReconcile()
  }

  markUnsettled(): void {
    this.settled = false
    this.backgroundWake = false
    this.lastSettledGeneration = null
    this.lastSettledStatus = null
    this.clearBackgroundReconcile()
  }

  scheduleBackgroundReconcile(
    intervalMs: number,
    wake: () => void,
    canWake: () => boolean = () => true
  ): void {
    this.backgroundWake = false
    if (!this.enabled || !this.settled || this.reconcileTimer || intervalMs <= 0) {
      return
    }
    this.reconcileTimer = setTimeout(() => {
      this.reconcileTimer = null
      if (!this.enabled) {
        return
      }
      if (!canWake()) {
        // Expire the status so the next status request starts the scanner instead of repeating it.
        this.lastSettledStatus = null
        this.scheduleBackgroundReconcile(intervalMs, wake, canWake)
        return
      }
      this.settled = false
      this.backgroundWake = true
      this.lastSettledGeneration = null
      this.lastSettledStatus = null
      wake()
    }, intervalMs)
    this.reconcileTimer.unref?.()
  }

  clearBackgroundReconcile(): void {
    if (this.reconcileTimer) {
      clearTimeout(this.reconcileTimer)
      this.reconcileTimer = null
    }
  }
}

/**
 * Queue cache invalidations while the scanner child is retired so cold-tier SQLite rows are
 * deleted on the next spawn without waking a sleeping process just to invalidate cache.
 */
export class AiVaultServiceDeferredInvalidations {
  private readonly queued = new Set<string>()
  private inflight: string[] = []

  enqueue(paths: readonly string[]): void {
    for (const path of paths) {
      this.queued.delete(path)
      this.queued.add(path)
    }
    while (this.queued.size > MAX_DEFERRED_INVALIDATIONS) {
      const oldest = this.queued.values().next().value
      if (oldest === undefined) {
        break
      }
      this.queued.delete(oldest)
    }
  }

  takeForInit(): string[] | undefined {
    if (this.queued.size === 0) {
      this.inflight = []
      return undefined
    }
    const pending = [...this.queued]
    this.queued.clear()
    this.inflight = pending
    return pending
  }

  confirmReady(): void {
    this.inflight = []
  }

  restoreOnFault(): void {
    if (this.inflight.length === 0) {
      return
    }
    const pending = this.inflight
    this.inflight = []
    this.enqueue(pending)
  }

  clear(): void {
    this.queued.clear()
    this.inflight = []
  }
}
