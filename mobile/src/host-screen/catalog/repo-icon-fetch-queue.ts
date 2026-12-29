import { MAX_REPO_ICON_IDS_PER_READ } from '../../../../src/shared/sidebar-list/catalog/repo-icon-data-urls-contract'

// Matches the host's 5-minute negative cache so automatic retries wait for it to expire.
export const NULL_ICON_RETRY_COOLDOWN_MS = 5 * 60 * 1000
export const TRANSPORT_FAILURE_RETRY_COOLDOWN_MS = 60 * 1000
export const MAX_ICON_FETCH_ATTEMPTS = 3
export const MAX_TRACKED_ICON_IDS = 512

export type RepoIconFailureRecord = {
  attempts: number
  retryAfter: number
}

export type RepoIconBatchOutcome =
  | { kind: 'answered'; icons: readonly { id: string; dataUrl: string | null }[] }
  | { kind: 'failed' }
  | { kind: 'unavailable' }

export type RepoIconBatch = {
  ids: string[]
  epoch: number
}

export type RepoIconFetchQueueOptions = {
  batchSize?: number
  maxAttempts?: number
  maxTrackedIds?: number
  nullCooldownMs?: number
  transportCooldownMs?: number
}

export type RepoIconBatchSettlement = {
  changed: boolean
  needsRequeue: string[]
}

/**
 * Serializes repo-icon reads to one in-flight batch, bounds cache size, and gates retries
 * on cooldowns and an attempt cap until a manual refresh or reconnect clears them.
 */
export class RepoIconFetchQueue {
  private readonly batchSize: number
  private readonly maxAttempts: number
  private readonly maxTrackedIds: number
  private readonly nullCooldownMs: number
  private readonly transportCooldownMs: number
  private readonly resolved = new Map<string, string>()
  private readonly failures = new Map<string, RepoIconFailureRecord>()
  private readonly inFlight = new Set<string>()
  private readonly queuedSet = new Set<string>()
  private readonly queued: string[] = []
  private activeIds = new Set<string>()
  private unavailable = false
  private retryEpoch = 0

  constructor(options: RepoIconFetchQueueOptions = {}) {
    this.batchSize = options.batchSize ?? MAX_REPO_ICON_IDS_PER_READ
    this.maxAttempts = options.maxAttempts ?? MAX_ICON_FETCH_ATTEMPTS
    this.maxTrackedIds = options.maxTrackedIds ?? MAX_TRACKED_ICON_IDS
    this.nullCooldownMs = options.nullCooldownMs ?? NULL_ICON_RETRY_COOLDOWN_MS
    this.transportCooldownMs = options.transportCooldownMs ?? TRANSPORT_FAILURE_RETRY_COOLDOWN_MS
  }

  /** Aligns the queue and cache floor with the current catalog so >maxTrackedIds catalogs neither starve nor churn. */
  sync(ids: readonly string[], now: number): boolean {
    const nextActive = new Set(ids)
    this.activeIds = nextActive
    if (this.queued.length > 0) {
      let writeIndex = 0
      for (let readIndex = 0; readIndex < this.queued.length; readIndex += 1) {
        const id = this.queued[readIndex]!
        if (nextActive.has(id)) {
          this.queued[writeIndex] = id
          writeIndex += 1
        } else {
          this.queuedSet.delete(id)
        }
      }
      this.queued.length = writeIndex
    }
    const trimmedResolved = this.trimMap(this.resolved)
    this.trimMap(this.failures)
    this.enqueue(ids, now)
    return trimmedResolved
  }

  enqueue(ids: readonly string[], now: number): void {
    if (this.unavailable) {
      return
    }
    const queueLimit = this.effectiveCap()
    for (const id of ids) {
      const cached = this.resolved.get(id)
      if (cached !== undefined) {
        this.resolved.delete(id)
        this.resolved.set(id, cached)
        continue
      }
      if (this.inFlight.has(id) || this.queuedSet.has(id)) {
        continue
      }
      const failure = this.failures.get(id)
      if (failure && (failure.attempts >= this.maxAttempts || now < failure.retryAfter)) {
        continue
      }
      if (this.queued.length >= queueLimit) {
        break
      }
      this.queued.push(id)
      this.queuedSet.add(id)
    }
  }

  takeNextBatch(): RepoIconBatch | null {
    if (this.unavailable || this.inFlight.size > 0 || this.queued.length === 0) {
      return null
    }
    const ids = this.queued.splice(0, this.batchSize)
    for (const id of ids) {
      this.queuedSet.delete(id)
      this.inFlight.add(id)
    }
    return { ids, epoch: this.retryEpoch }
  }

  settleBatch(
    batch: RepoIconBatch,
    outcome: RepoIconBatchOutcome,
    now: number
  ): RepoIconBatchSettlement {
    for (const id of batch.ids) {
      this.inFlight.delete(id)
    }
    const staleEpoch = batch.epoch !== this.retryEpoch
    if (outcome.kind === 'unavailable') {
      if (staleEpoch) {
        return { changed: false, needsRequeue: [...batch.ids] }
      }
      this.unavailable = true
      this.clearPendingQueue()
      return { changed: false, needsRequeue: [] }
    }
    if (outcome.kind === 'failed') {
      if (staleEpoch) {
        return { changed: false, needsRequeue: [...batch.ids] }
      }
      for (const id of batch.ids) {
        this.recordFailure(id, now, this.transportCooldownMs)
      }
      return { changed: false, needsRequeue: [] }
    }
    const byId = new Map<string, string | null>()
    for (const entry of outcome.icons) {
      byId.set(entry.id, entry.dataUrl)
    }
    let changed = false
    const needsRequeue: string[] = []
    for (const id of batch.ids) {
      const dataUrl = byId.get(id) ?? null
      if (typeof dataUrl === 'string' && dataUrl.length > 0) {
        this.failures.delete(id)
        if (this.rememberResolved(id, dataUrl)) {
          changed = true
        }
      } else if (staleEpoch) {
        needsRequeue.push(id)
      } else {
        this.recordFailure(id, now, this.nullCooldownMs)
      }
    }
    return { changed, needsRequeue }
  }

  resetRetries(options?: { clearUnavailable?: boolean }): void {
    this.retryEpoch += 1
    this.failures.clear()
    if (options?.clearUnavailable) {
      this.unavailable = false
    }
  }

  clearPendingQueue(): void {
    this.queued.length = 0
    this.queuedSet.clear()
  }

  snapshotResolved(): ReadonlyMap<string, string | null> {
    return new Map(this.resolved)
  }

  private rememberResolved(id: string, dataUrl: string): boolean {
    const previous = this.resolved.get(id)
    this.resolved.delete(id)
    this.resolved.set(id, dataUrl)
    this.trimMap(this.resolved)
    return previous !== dataUrl
  }

  private recordFailure(id: string, now: number, cooldownMs: number): void {
    const previous = this.failures.get(id)
    const attempts = (previous?.attempts ?? 0) + 1
    this.failures.delete(id)
    this.failures.set(id, { attempts, retryAfter: now + cooldownMs })
    this.trimMap(this.failures)
  }

  private effectiveCap(): number {
    return Math.max(this.maxTrackedIds, this.activeIds.size)
  }

  private trimMap<Value>(map: Map<string, Value>): boolean {
    const limit = this.effectiveCap()
    if (map.size <= limit) {
      return false
    }
    if (this.activeIds.size > 0) {
      for (const key of map.keys()) {
        if (map.size <= limit) {
          return true
        }
        if (!this.activeIds.has(key)) {
          map.delete(key)
        }
      }
    }
    while (map.size > limit) {
      const oldest = map.keys().next().value
      if (oldest === undefined) {
        break
      }
      map.delete(oldest)
    }
    return true
  }
}
