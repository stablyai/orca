import { existsSync, readFileSync } from 'node:fs'
import { clampUsedPercent } from '../../../shared/agent-usage/display/usage-percentage-display'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  buildUsageReadingSeriesKey,
  createEmptyUsageReadingsSnapshot,
  DEFAULT_USAGE_READINGS_ACCOUNT_KEY,
  extractUsageReadingWindows,
  parseUsageReadingSeriesKey,
  parseUsageReadingsSnapshot,
  USAGE_READINGS_RETENTION_SEC,
  USAGE_READINGS_VERSION,
  type UsageReadingSeries,
  type UsageReadingsSnapshot
} from '../../../shared/agent-usage/rate-limits/usage-readings-types'
import { AtomicSnapshotWriter } from '../../persistence/atomic-snapshot-writer'

const WRITE_DEBOUNCE_MS = 2_000
/** Ignore small API clock jitter when deciding whether a window reset timestamp shifted. */
const RESET_CHANGE_TOLERANCE_SEC = 60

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

function resolveAccountKey(limits: ProviderRateLimits, explicitAccountKey?: string | null): string {
  const candidate =
    explicitAccountKey ??
    limits.usageMetadata?.readingAccount?.accountId ??
    limits.usageMetadata?.account?.id ??
    null
  const trimmed = candidate?.trim()
  return trimmed ? trimmed : DEFAULT_USAGE_READINGS_ACCOUNT_KEY
}

/** Local 14-day history of provider rate-limit readings, stored in userData/orca-usage-readings.json. */
export class UsageReadingsStore {
  private readonly writer: AtomicSnapshotWriter
  private readonly debounceMs: number
  private readonly now: () => number
  private loaded = false
  private dirty = false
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
    if (tSec < nowSec - USAGE_READINGS_RETENTION_SEC) {
      return false
    }

    const accountKey = resolveAccountKey(limits, explicitAccountKey)
    let changed = false

    for (const { windowKey, window } of windows) {
      const seriesKey = buildUsageReadingSeriesKey(hostId, limits.provider, accountKey, windowKey)
      const used = clampUsedPercent(window.usedPercent)
      const resetsAtSec =
        window.resetsAt !== null && Number.isFinite(window.resetsAt) && window.resetsAt > 0
          ? Math.floor(window.resetsAt / 1000)
          : null
      const windowMinutes = Math.round(window.windowMinutes)
      let series = this.snapshot.series[seriesKey]
      if (!series) {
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
      const shouldAppend =
        !last || Math.abs(used - last[1]) >= 1 || hasResetsAtChanged(last[2], resetsAtSec)
      if (shouldAppend) {
        series.points.push([tSec, used, resetsAtSec])
        changed = true
      }
    }

    if (this.pruneExpired(nowSec)) {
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
    let deleted = false
    for (const key of Object.keys(this.snapshot.series)) {
      const parsed = parseUsageReadingSeriesKey(key)
      if (
        parsed &&
        parsed.hostId === hostId &&
        parsed.provider === provider &&
        parsed.accountKey === trimmed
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
    const series: Record<string, UsageReadingSeries> = {}
    for (const [key, entry] of Object.entries(this.snapshot.series)) {
      if (hostId !== undefined) {
        const parsed = parseUsageReadingSeriesKey(key)
        if (!parsed || parsed.hostId !== hostId) {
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
    if (!this.dirty || this.stopped) {
      await this.writer.waitForPendingWrite()
      return
    }
    this.dirty = false
    this.pruneExpired(Math.floor(this.now() / 1000))
    await this.writer.write(() => JSON.stringify(this.snapshot))
  }

  stop(): void {
    this.stopped = true
    this.clearDebounceTimer()
    if (this.dirty) {
      this.dirty = false
      this.pruneExpired(Math.floor(this.now() / 1000))
      try {
        this.writer.writeSync(() => JSON.stringify(this.snapshot))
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
    let changed = false
    for (const [key, entry] of Object.entries(this.snapshot.series)) {
      const kept = entry.points.filter((point) => point[0] >= cutoffSec)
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
    this.dirty = true
    if (this.stopped || this.debounceTimer !== null) {
      return
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      if (!this.dirty || this.stopped) {
        return
      }
      this.dirty = false
      this.pruneExpired(Math.floor(this.now() / 1000))
      void this.writer
        .write(() => JSON.stringify(this.snapshot))
        .catch((error: unknown) => {
          console.warn('[usage-readings] Failed to persist readings store:', error)
        })
    }, this.debounceMs)
    this.debounceTimer.unref?.()
  }

  private clearDebounceTimer(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
  }
}
