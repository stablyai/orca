import { readFile, stat } from 'node:fs/promises'
import { clampUsedPercent } from '#shared/agent-usage/display/usage-percentage-display'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  buildUsageReadingSeriesKey,
  cloneUsageReadingsSnapshot,
  createEmptyUsageReadingsSnapshot,
  extractUsageReadingWindows,
  hasUsageReadingResetChanged,
  MAX_FUTURE_CLOCK_SKEW_SEC,
  MAX_POINTS_PER_SERIES,
  normalizeUsageReadingAccountKey,
  thinUsageReadingPoints,
  MAX_SERIES_COUNT,
  parseUsageReadingSeriesKey,
  parseUsageReadingsSnapshot,
  pruneUsageReadingsSnapshot,
  resolveUsageReadingAccountKey,
  USAGE_READINGS_RETENTION_SEC,
  type UsageReadingsSnapshot
} from '#shared/agent-usage/rate-limits/usage-readings-types'
import { AtomicSnapshotWriter } from '../../persistence/atomic-snapshot-writer'
import { PendingReadingsOps, readingsAccountKey } from './pending-readings-ops'

// Chart cache: batch rewrites (stop() flushes), prune hourly or after a clock rollback.
const WRITE_DEBOUNCE_MS = 5 * 60_000
const MAX_READINGS_FILE_BYTES = 2 * 1024 * 1024
const PRUNE_INTERVAL_SEC = 60 * 60

export type StoredUsageWindow = { window: RateLimitWindow; updatedAt: number }

export type UsageReadingsStoreOptions = {
  debounceMs?: number
  now?: () => number
}

/** Local 14-day history of provider rate-limit readings, stored in userData/orca-usage-readings.json. */
export class UsageReadingsStore {
  private readonly writer: AtomicSnapshotWriter
  private readonly debounceMs: number
  private readonly now: () => number
  private loaded = false
  private loadPromise: Promise<void> | null = null
  private readonly pendingOps = new PendingReadingsOps(4, MAX_SERIES_COUNT)
  private lastPruneSec = Number.NEGATIVE_INFINITY
  private lastSeenSec = Number.NEGATIVE_INFINITY
  private mutationVersion = 0
  private committedVersion = 0
  /** Read times newer than the file; they wait for the next write instead of causing one. */
  private hasUnsavedReadTimes = false
  private stopped = false
  private snapshot: UsageReadingsSnapshot = createEmptyUsageReadingsSnapshot()
  private debounceTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly filePath: string,
    options: UsageReadingsStoreOptions = {}
  ) {
    this.debounceMs = options.debounceMs ?? WRITE_DEBOUNCE_MS
    this.now = options.now ?? Date.now
    this.writer = new AtomicSnapshotWriter(() => this.filePath, {
      fileMode: 0o600,
      skipUnchanged: true
    })
  }

  recordProviderLimits(
    hostId: string,
    limits: ProviderRateLimits | null | undefined,
    explicitAccountKey?: string | null,
    nowMs?: number
  ): boolean {
    if (this.stopped || !limits || limits.status !== 'ok') {
      return false
    }
    const slot = limits.usageMetadata?.readingAccount
    if (slot?.runtime === 'wsl' && !slot.accountId && !explicitAccountKey) {
      return false
    }
    if (!this.loaded) {
      const capturedNow = nowMs ?? this.now()
      const accountKey = resolveUsageReadingAccountKey(limits, explicitAccountKey)
      this.pendingOps.addRecord(readingsAccountKey(hostId, limits.provider, accountKey), () =>
        this.applyRecordProviderLimits(hostId, limits, explicitAccountKey, capturedNow)
      )
      void this.ensureLoaded()
      return true
    }
    return this.applyRecordProviderLimits(hostId, limits, explicitAccountKey, nowMs)
  }

  recordAntigravityAccounts(hostId: string, accounts: readonly AntigravityAccountUsage[]): void {
    for (const account of accounts) {
      if (account.rateLimits?.status === 'ok') {
        this.recordProviderLimits(hostId, account.rateLimits, account.accountId)
      }
    }
  }

  deleteAccount(hostId: string, provider: string, accountKey: string): boolean {
    if (this.stopped || !accountKey.trim()) {
      return false
    }
    if (!this.loaded) {
      this.pendingOps.addDelete(readingsAccountKey(hostId, provider, accountKey))
      void this.ensureLoaded()
      return true
    }
    return this.applyDeleteAccount(readingsAccountKey(hostId, provider, accountKey))
  }

  async getSnapshot(hostId?: string): Promise<UsageReadingsSnapshot> {
    await this.ensureLoaded()
    if (this.pruneExpired(Math.floor(this.now() / 1000))) {
      this.markDirtyAndSchedule()
    }
    return cloneUsageReadingsSnapshot(this.snapshot, hostId)
  }

  async latestWindow(
    hostId: string,
    provider: string,
    accountId: string | null,
    windowKey: string
  ): Promise<StoredUsageWindow | null> {
    await this.ensureLoaded()
    const accountKey = normalizeUsageReadingAccountKey(accountId)
    const series =
      this.snapshot.series[buildUsageReadingSeriesKey(hostId, provider, accountKey, windowKey)]
    const last = series?.points.at(-1)
    return last
      ? {
          window: {
            usedPercent: last[1],
            windowMinutes: series.windowMinutes,
            resetsAt: last[2] === null ? null : last[2] * 1000,
            resetDescription: null
          },
          updatedAt: (series.readSec ?? last[0]) * 1000
        }
      : null
  }

  async flush(): Promise<void> {
    await this.ensureLoaded()
    this.clearDebounceTimer()
    if (this.stopped || this.mutationVersion <= this.committedVersion) {
      await this.writer.waitForPendingWrite()
      return
    }
    await this.persistAsync()
  }

  stop(): void {
    this.stopped = true
    this.clearDebounceTimer()
    // Quit before the first load: a pending delete can't be matched, so drop the whole cache.
    if (!this.loaded && this.pendingOps.hasDeletes()) {
      this.snapshot = createEmptyUsageReadingsSnapshot()
      this.loaded = true
      this.mutationVersion += 1
    }
    this.pendingOps.clear()
    if (this.loaded && (this.mutationVersion > this.committedVersion || this.hasUnsavedReadTimes)) {
      this.pruneExpired(Math.floor(this.now() / 1000))
      try {
        this.writer.writeSync(() => JSON.stringify(this.snapshot))
        this.committedVersion = this.mutationVersion
      } catch (error) {
        console.warn('[usage-readings] Failed to flush readings on stop:', error)
      }
    }
    this.writer.close()
  }

  private ensureLoaded(): Promise<void> {
    if (this.loaded) {
      return Promise.resolve()
    }
    this.loadPromise ??= this.loadFromDisk()
    return this.loadPromise
  }

  private async loadFromDisk(): Promise<void> {
    try {
      const info = await stat(this.filePath)
      if (info.size > MAX_READINGS_FILE_BYTES) {
        console.warn('[usage-readings] Ignoring oversized readings store, starting empty')
      } else {
        const rawText = await readFile(this.filePath, 'utf-8')
        const parsed = parseUsageReadingsSnapshot(JSON.parse(rawText))
        if (!parsed) {
          console.warn('[usage-readings] Ignoring invalid readings store schema')
        } else {
          this.snapshot = parsed.snapshot
          const pruned = this.pruneExpired(Math.floor(this.now() / 1000))
          if (!pruned && !parsed.sanitized) {
            this.writer.primeCommittedContent(rawText)
          } else {
            this.markDirtyAndSchedule()
          }
        }
      }
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        console.warn('[usage-readings] Failed to load readings store, starting empty:', error)
        this.snapshot = createEmptyUsageReadingsSnapshot()
      }
    }
    this.loaded = true
    if (!this.stopped) {
      const { deletedAccounts, records } = this.pendingOps.drain()
      if (deletedAccounts === null) {
        this.snapshot = createEmptyUsageReadingsSnapshot()
        this.markDirtyAndSchedule()
      }
      for (const key of deletedAccounts ?? []) {
        this.applyDeleteAccount(key)
      }
      for (const run of records) {
        run()
      }
    }
  }

  private applyRecordProviderLimits(
    hostId: string,
    limits: ProviderRateLimits,
    explicitAccountKey?: string | null,
    nowMs?: number
  ): boolean {
    const windows = extractUsageReadingWindows(limits)
    if (windows.length === 0) {
      return false
    }
    const currentMs = nowMs ?? this.now()
    const nowSec = Math.floor(currentMs / 1000)
    const readingMs =
      typeof limits.updatedAt === 'number' &&
      Number.isFinite(limits.updatedAt) &&
      limits.updatedAt > 0
        ? Math.min(limits.updatedAt, currentMs)
        : currentMs
    const tSec = Math.floor(readingMs / 1000)
    if (tSec < nowSec - USAGE_READINGS_RETENTION_SEC || tSec > nowSec + MAX_FUTURE_CLOCK_SKEW_SEC) {
      return false
    }
    const accountKey = resolveUsageReadingAccountKey(limits, explicitAccountKey)
    const pruneDue = nowSec - this.lastPruneSec >= PRUNE_INTERVAL_SEC || nowSec < this.lastSeenSec
    this.lastSeenSec = nowSec
    let changed = pruneDue && this.pruneExpired(nowSec)

    for (const { windowKey, window } of windows) {
      const seriesKey = buildUsageReadingSeriesKey(hostId, limits.provider, accountKey, windowKey)
      const used = clampUsedPercent(window.usedPercent)
      const resetsAtSec =
        window.resetsAt !== null && Number.isFinite(window.resetsAt) && window.resetsAt > 0
          ? Math.floor(window.resetsAt / 1000)
          : null
      const windowMinutes = Math.max(1, Math.round(window.windowMinutes))
      let series = this.snapshot.series[seriesKey]
      if (!series) {
        if (Object.keys(this.snapshot.series).length >= MAX_SERIES_COUNT) {
          continue
        }
        series = { windowMinutes, points: [] }
        this.snapshot.series[seriesKey] = series
      } else if (series.windowMinutes !== windowMinutes) {
        series.windowMinutes = windowMinutes
        changed = true
      }

      const last = series.points.at(-1)
      if (last && tSec < last[0]) {
        continue
      }
      if (
        last &&
        Math.abs(used - last[1]) < 1 &&
        !hasUsageReadingResetChanged(last[2], resetsAtSec)
      ) {
        if (tSec > (series.readSec ?? last[0])) {
          series.readSec = tSec
          this.hasUnsavedReadTimes = true
        }
        continue
      }
      if (last && series.readSec !== undefined && series.readSec < tSec) {
        // Where the quiet stretch ended, so the chart does not spread this rise over it.
        series.points.push([series.readSec, last[1], last[2]])
      }
      delete series.readSec
      if (series.points.at(-1)?.[0] === tSec) {
        series.points[series.points.length - 1] = [tSec, used, resetsAtSec]
      } else {
        series.points.push([tSec, used, resetsAtSec])
        if (series.points.length > MAX_POINTS_PER_SERIES) {
          series.points = thinUsageReadingPoints(series.points)
        }
      }
      changed = true
    }

    if (changed) {
      this.markDirtyAndSchedule()
    }
    return changed
  }

  private applyDeleteAccount(accountKey: string): boolean {
    let deleted = false
    for (const key of Object.keys(this.snapshot.series)) {
      const parsed = parseUsageReadingSeriesKey(key)
      if (parsed && `${parsed.hostId}|${parsed.provider}|${parsed.accountKey}` === accountKey) {
        delete this.snapshot.series[key]
        deleted = true
      }
    }
    if (deleted) {
      this.markDirtyAndSchedule()
    }
    return deleted
  }

  private pruneExpired(nowSec: number): boolean {
    this.lastPruneSec = nowSec
    return pruneUsageReadingsSnapshot(this.snapshot, nowSec)
  }

  private markDirtyAndSchedule(): void {
    this.mutationVersion += 1
    if (this.stopped || this.debounceTimer !== null) {
      return
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      if (this.stopped || this.mutationVersion <= this.committedVersion) {
        return
      }
      void this.persistAsync().catch((error: unknown) => {
        console.warn('[usage-readings] Failed to persist readings store:', error)
      })
    }, this.debounceMs)
    this.debounceTimer.unref?.()
  }

  private async persistAsync(): Promise<void> {
    const targetVersion = this.mutationVersion
    this.pruneExpired(Math.floor(this.now() / 1000))
    await this.writer.write(() => {
      this.hasUnsavedReadTimes = false
      return JSON.stringify(this.snapshot)
    })
    if (!this.stopped) {
      this.committedVersion = Math.max(this.committedVersion, targetVersion)
    }
  }

  private clearDebounceTimer(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
  }
}
