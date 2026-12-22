import type { ChildProcess } from 'node:child_process'
import type { AiVaultSearchStatus } from '../../../shared/ai-vault/search/ai-vault-search-types'
import { AI_VAULT_SERVICE_READY_TIMEOUT_MS } from './session-scanner-service-client-state'
import { unavailableSessionSearchStatus } from '../../../shared/ai-vault/search/ai-vault-search-unavailable-status'
import type { AiVaultSessionSearchInit } from './session-scanner-service-protocol'

const MAX_DEFERRED_INVALIDATIONS = 4_096

export type AiVaultSessionSearchStateTransition =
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
    epoch: number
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
    this.lastSettledGeneration = status.generation
    // Never cache a status whose enabled flag disagrees with the active setting.
    this.lastSettledStatus = this.enabled && status.enabled ? status : null
    return changed ? 'settled-changed' : 'settled-unchanged'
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

  scheduleBackgroundReconcile(intervalMs: number, wake: () => void): void {
    this.backgroundWake = false
    if (!this.enabled || !this.settled || this.reconcileTimer || intervalMs <= 0) {
      return
    }
    this.reconcileTimer = setTimeout(() => {
      this.reconcileTimer = null
      if (!this.enabled) {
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

export type AiVaultServiceInvalidation = {
  resolve: () => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

export class AiVaultServiceInvalidations {
  private readonly pending = new Map<number, AiVaultServiceInvalidation>()
  private readonly unacked = new Map<number, () => void>()
  private generation = 0

  get size(): number {
    return this.pending.size + this.unacked.size
  }

  open(
    timeoutMs: number,
    onTimeout: (generation: number) => void,
    send: (generation: number) => void,
    onAcknowledged?: () => void
  ): Promise<void> {
    const generation = ++this.generation
    if (onAcknowledged) {
      this.unacked.set(generation, onAcknowledged)
    }
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => onTimeout(generation), timeoutMs)
      timer.unref?.()
      this.pending.set(generation, { resolve, reject, timer })
      send(generation)
    })
  }

  /** IPC ordering protects later requests; only idle children fault on missing acknowledgement. */
  send(
    child: ChildProcess,
    paths: string[],
    lanes: { busy: () => boolean; onFault: (error: Error) => void },
    onAcknowledged?: () => void
  ): Promise<void> {
    return this.open(
      AI_VAULT_SERVICE_READY_TIMEOUT_MS,
      (generation) =>
        lanes.busy()
          ? void this.resolvePending(generation)
          : lanes.onFault(new Error('AI Vault service cache invalidation timed out.')),
      (generation) => child.send({ type: 'invalidate', generation, paths }),
      onAcknowledged
    )
  }

  private resolvePending(generation: number): boolean {
    const entry = this.pending.get(generation)
    if (!entry) {
      return false
    }
    clearTimeout(entry.timer)
    this.pending.delete(generation)
    entry.resolve()
    return true
  }

  settle(generation: number): boolean {
    const settled = this.resolvePending(generation)
    const onAck = this.unacked.get(generation)
    if (onAck) {
      this.unacked.delete(generation)
      onAck()
      return true
    }
    return settled
  }

  rejectAll(error: Error): void {
    this.unacked.clear()
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pending.clear()
  }
}
