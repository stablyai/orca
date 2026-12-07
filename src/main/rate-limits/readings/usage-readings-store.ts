import { existsSync, readFileSync, statSync } from 'node:fs'
import { clampUsedPercent } from '../../../shared/agent-usage/display/usage-percentage-display'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  buildUsageReadingSeriesKey,
  createEmptyUsageReadingsSnapshot,
  extractUsageReadingWindows,
  MAX_FUTURE_CLOCK_SKEW_SEC,
  MAX_POINTS_PER_SERIES,
  MAX_SERIES_COUNT,
  normalizeUsageReadingAccountKey,
  parseUsageReadingSeriesKey,
  parseUsageReadingsSnapshot,
  resolveUsageReadingAccountKey,
  sanitizeUsageReadingKeySegment,
  USAGE_READINGS_RETENTION_SEC,
  USAGE_READINGS_VERSION,
  type UsageReadingSeries,
  type UsageReadingsSnapshot
} from '../../../shared/agent-usage/rate-limits/usage-readings-types'
import { AtomicSnapshotWriter } from '../../persistence/atomic-snapshot-writer'

const WRITE_DEBOUNCE_MS = 2_000
/** Ignore small API clock jitter when deciding whether a window reset timestamp shifted. */
const RESET_CHANGE_TOLERANCE_SEC = 60
const MAX_READINGS_FILE_BYTES = 2 * 1024 * 1024

export type UsageReadingsStoreOptions = {
  debounceMs?: number
  now?: () => number
}

function hasResetsAtChanged(previous: number | null, next: number | null): boolean {
  if (previous === null && next === null) {
    return false
  }
  if (previous === null || next === null) {
    return true
  }
  return Math.abs(next - previous) >= RESET_CHANGE_TOLERANCE_SEC
}

/** Local 14-day history of provider rate-limit readings, stored in userData/orca-usage-readings.json. */
export class UsageReadingsStore {
  private readonly writer: AtomicSnapshotWriter
  private readonly debounceMs: number
  private readonly now: () => number
  private loaded = false
  private mutationVersion = 0
  private committedVersion = 0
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
    const windows = extractUsageReadingWindows(limits)
    if (windows.length === 0) {
      return false
    }
    this.ensureLoaded()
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
    let changed = this.pruneExpired(nowSec)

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
      const shouldRecord =
        !last || Math.abs(used - last[1]) >= 1 || hasResetsAtChanged(last[2], resetsAtSec)
      if (!shouldRecord) {
        continue
      }
      if (last && tSec === last[0]) {
        series.points[series.points.length - 1] = [tSec, used, resetsAtSec]
      } else {
        series.points.push([tSec, used, resetsAtSec])
        if (series.points.length > MAX_POINTS_PER_SERIES) {
          series.points.splice(0, series.points.length - MAX_POINTS_PER_SERIES)
        }
      }
      changed = true
    }

    if (changed) {
      this.markDirtyAndSchedule()
    }
    return changed
  }

  recordAntigravityAccounts(hostId: string, accounts: readonly AntigravityAccountUsage[]): void {
    for (const account of accounts) {
      if (account.rateLimits?.status === 'ok') {
        this.recordProviderLimits(hostId, account.rateLimits, account.accountId)
      }
    }
  }

  deleteAccount(hostId: string, provider: string, accountKey: string): boolean {
    if (this.stopped) {
      return false
    }
    this.ensureLoaded()
    const trimmed = accountKey.trim()
    if (!trimmed) {
      return false
    }
    const targetHost = sanitizeUsageReadingKeySegment(hostId)
    const targetProvider = sanitizeUsageReadingKeySegment(provider)
    const targetAccount = sanitizeUsageReadingKeySegment(normalizeUsageReadingAccountKey(trimmed))
    let deleted = false
    for (const key of Object.keys(this.snapshot.series)) {
      const parsed = parseUsageReadingSeriesKey(key)
      if (
        parsed &&
        parsed.hostId === targetHost &&
        parsed.provider === targetProvider &&
        parsed.accountKey === targetAccount
      ) {
        delete this.snapshot.series[key]
        deleted = true
      }
    }
    if (deleted) {
      this.markDirtyAndSchedule()
    }
    return deleted
  }

  getSnapshot(hostId?: string): UsageReadingsSnapshot {
    this.ensureLoaded()
    const nowSec = Math.floor(this.now() / 1000)
    if (this.pruneExpired(nowSec)) {
      this.markDirtyAndSchedule()
    }
    const targetHost = hostId !== undefined ? sanitizeUsageReadingKeySegment(hostId) : undefined
    const series: Record<string, UsageReadingSeries> = {}
    for (const [key, entry] of Object.entries(this.snapshot.series)) {
      if (targetHost !== undefined) {
        const parsed = parseUsageReadingSeriesKey(key)
        if (!parsed || parsed.hostId !== targetHost) {
          continue
        }
      }
      series[key] = {
        windowMinutes: entry.windowMinutes,
        points: entry.points.map(([t, u, r]) => [t, u, r] as const)
      }
    }
    return { version: USAGE_READINGS_VERSION, series }
  }

  async flush(): Promise<void> {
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
    if (this.mutationVersion > this.committedVersion) {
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

  private ensureLoaded(): void {
    if (this.loaded) {
      return
    }
    this.loaded = true
    if (!existsSync(this.filePath)) {
      return
    }
    try {
      if (statSync(this.filePath).size > MAX_READINGS_FILE_BYTES) {
        console.warn('[usage-readings] Ignoring oversized readings store, starting empty')
        return
      }
      const rawText = readFileSync(this.filePath, 'utf-8')
      const parsed = parseUsageReadingsSnapshot(JSON.parse(rawText))
      if (!parsed) {
        console.warn('[usage-readings] Ignoring invalid readings store schema')
        return
      }
      this.snapshot = parsed.snapshot
      const pruned = this.pruneExpired(Math.floor(this.now() / 1000))
      if (!pruned && !parsed.sanitized) {
        this.writer.primeCommittedContent(rawText)
      } else {
        this.markDirtyAndSchedule()
      }
    } catch (error) {
      console.warn('[usage-readings] Failed to load readings store, starting empty:', error)
      this.snapshot = createEmptyUsageReadingsSnapshot()
    }
  }

  private pruneExpired(nowSec: number): boolean {
    const cutoffSec = nowSec - USAGE_READINGS_RETENTION_SEC
    const maxAllowedSec = nowSec + MAX_FUTURE_CLOCK_SKEW_SEC
    let changed = false
    for (const [key, entry] of Object.entries(this.snapshot.series)) {
      const kept = entry.points.filter(
        (point) => point[0] >= cutoffSec && point[0] <= maxAllowedSec
      )
      if (kept.length === 0) {
        delete this.snapshot.series[key]
        changed = true
      } else if (kept.length !== entry.points.length) {
        entry.points = kept
        changed = true
      }
    }
    return changed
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
    await this.writer.write(() => JSON.stringify(this.snapshot))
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
