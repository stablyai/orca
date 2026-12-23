import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  buildUsageReadingSeriesKey,
  LOCAL_USAGE_READINGS_HOST_ID,
  hasUsageReadingResetChanged,
  MAX_POINTS_PER_SERIES,
  parseUsageReadingsSnapshot,
  thinUsageReadingPoints,
  USAGE_READINGS_RETENTION_SEC,
  type UsageReadingPoint
} from '../../../shared/agent-usage/rate-limits/usage-readings-types'
import { UsageReadingsStore } from './usage-readings-store'

const BASE_MS = Date.UTC(2026, 4, 15, 12, 0, 0)
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

function makeCodexLimits(overrides: {
  updatedAt: number
  sessionUsed: number
  weeklyUsed: number
  sessionResetsAt?: number | null
  weeklyResetsAt?: number | null
  accountId?: string | null
  status?: ProviderRateLimits['status']
}): ProviderRateLimits {
  return {
    provider: 'codex',
    status: overrides.status ?? 'ok',
    updatedAt: overrides.updatedAt,
    error: null,
    session: {
      usedPercent: overrides.sessionUsed,
      windowMinutes: 300,
      resetsAt: overrides.sessionResetsAt ?? overrides.updatedAt + 3 * HOUR_MS,
      resetDescription: '3h'
    },
    weekly: {
      usedPercent: overrides.weeklyUsed,
      windowMinutes: 10080,
      resetsAt: overrides.weeklyResetsAt ?? overrides.updatedAt + 4 * DAY_MS,
      resetDescription: '4d'
    },
    usageMetadata:
      overrides.accountId !== undefined
        ? {
            readingAccount: {
              accountId: overrides.accountId,
              runtime: 'host',
              wslDistro: null
            }
          }
        : undefined
  }
}

describe('UsageReadingsStore', () => {
  const tempDirs: string[] = []

  function createTempFile(): string {
    const dir = mkdtempSync(join(tmpdir(), 'orca-usage-readings-'))
    tempDirs.push(dir)
    return join(dir, 'orca-usage-readings.json')
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('appends only on >=1% change or window reset shift and ignores small reset jitter', async () => {
    const filePath = createTempFile()
    let nowMs = BASE_MS
    const store = new UsageReadingsStore(filePath, { now: () => nowMs, debounceMs: 10 })
    await store.getSnapshot()

    const sessionReset = BASE_MS + 4 * HOUR_MS
    const weeklyReset = BASE_MS + 5 * DAY_MS

    expect(
      store.recordProviderLimits(
        LOCAL_USAGE_READINGS_HOST_ID,
        makeCodexLimits({
          updatedAt: nowMs,
          sessionUsed: 20,
          weeklyUsed: 40,
          sessionResetsAt: sessionReset,
          weeklyResetsAt: weeklyReset,
          accountId: 'acct-1'
        })
      )
    ).toBe(true)

    // Unchanged percent + 5-second API reset jitter: should not append.
    nowMs += 60_000
    expect(
      store.recordProviderLimits(
        LOCAL_USAGE_READINGS_HOST_ID,
        makeCodexLimits({
          updatedAt: nowMs,
          sessionUsed: 20.4,
          weeklyUsed: 40,
          sessionResetsAt: sessionReset + 5_000,
          weeklyResetsAt: weeklyReset - 5_000,
          accountId: 'acct-1'
        })
      )
    ).toBe(false)

    // Session climbs by 1 point -> appends only session.
    nowMs += 60_000
    expect(
      store.recordProviderLimits(
        LOCAL_USAGE_READINGS_HOST_ID,
        makeCodexLimits({
          updatedAt: nowMs,
          sessionUsed: 21,
          weeklyUsed: 40,
          sessionResetsAt: sessionReset,
          weeklyResetsAt: weeklyReset,
          accountId: 'acct-1'
        })
      )
    ).toBe(true)

    // Window resetsAt jumps to new 5h window while usedPercent is still 21 -> appends.
    nowMs += 60_000
    const nextSessionReset = sessionReset + 5 * HOUR_MS
    expect(
      store.recordProviderLimits(
        LOCAL_USAGE_READINGS_HOST_ID,
        makeCodexLimits({
          updatedAt: nowMs,
          sessionUsed: 21,
          weeklyUsed: 40,
          sessionResetsAt: nextSessionReset,
          weeklyResetsAt: weeklyReset,
          accountId: 'acct-1'
        })
      )
    ).toBe(true)

    // Non-ok readings are ignored.
    nowMs += 60_000
    expect(
      store.recordProviderLimits(
        LOCAL_USAGE_READINGS_HOST_ID,
        makeCodexLimits({
          updatedAt: nowMs,
          sessionUsed: 99,
          weeklyUsed: 99,
          accountId: 'acct-1',
          status: 'error'
        })
      )
    ).toBe(false)

    await store.flush()
    store.stop()

    // Reload into a fresh store and verify round-trip persistence.
    const reloaded = new UsageReadingsStore(filePath, { now: () => nowMs })
    const snapshot = await reloaded.getSnapshot(LOCAL_USAGE_READINGS_HOST_ID)
    const sessionKey = buildUsageReadingSeriesKey('local', 'codex', 'acct-1', 'session')
    const weeklyKey = buildUsageReadingSeriesKey('local', 'codex', 'acct-1', 'weekly')

    expect(snapshot.series[sessionKey]?.points).toHaveLength(3)
    expect(snapshot.series[sessionKey]?.points.map((point) => point[1])).toEqual([20, 21, 21])
    expect(snapshot.series[weeklyKey]?.points).toHaveLength(1)
    expect(snapshot.series[weeklyKey]?.points[0]?.[1]).toBe(40)
    reloaded.stop()
  })

  it('prunes readings older than 14 days on load and on write and drops empty series', async () => {
    const filePath = createTempFile()
    const nowSec = Math.floor(BASE_MS / 1000)
    const expiredSec = nowSec - USAGE_READINGS_RETENTION_SEC - 300
    const keptSec = nowSec - 2 * 3600

    const expiredKey = buildUsageReadingSeriesKey('local', 'codex', 'acct-old', 'weekly')
    const mixedKey = buildUsageReadingSeriesKey('local', 'codex', 'acct-keep', 'weekly')
    writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        series: {
          [expiredKey]: { windowMinutes: 10080, points: [[expiredSec, 55, null]] },
          [mixedKey]: {
            windowMinutes: 10080,
            points: [
              [expiredSec, 10, null],
              [keptSec, 35, null]
            ]
          }
        }
      }),
      'utf-8'
    )

    const store = new UsageReadingsStore(filePath, { now: () => BASE_MS, debounceMs: 10 })
    const snap = await store.getSnapshot()
    expect(snap.series[expiredKey]).toBeUndefined()
    expect(snap.series[mixedKey]?.points).toEqual([[keptSec, 35, null]])

    await store.flush()
    store.stop()

    const persisted = parseUsageReadingsSnapshot(JSON.parse(readFileSync(filePath, 'utf-8')))
    expect(persisted?.snapshot.series[expiredKey]).toBeUndefined()
    expect(persisted?.snapshot.series[mixedKey]?.points).toEqual([[keptSec, 35, null]])
  })

  it('deletes all series for a removed account without affecting other accounts or providers', async () => {
    const filePath = createTempFile()
    const store = new UsageReadingsStore(filePath, { now: () => BASE_MS, debounceMs: 10 })
    await store.getSnapshot()

    store.recordProviderLimits(
      'local',
      makeCodexLimits({ updatedAt: BASE_MS, sessionUsed: 15, weeklyUsed: 30, accountId: 'acct-a' })
    )
    store.recordProviderLimits(
      'local',
      makeCodexLimits({ updatedAt: BASE_MS, sessionUsed: 25, weeklyUsed: 50, accountId: 'acct-b' })
    )
    store.recordProviderLimits(
      'local',
      {
        provider: 'claude',
        status: 'ok',
        updatedAt: BASE_MS,
        error: null,
        session: { usedPercent: 10, windowMinutes: 300, resetsAt: null, resetDescription: null },
        weekly: null
      },
      'acct-a'
    )

    expect(store.deleteAccount('local', 'codex', 'acct-a')).toBe(true)
    expect(store.deleteAccount('local', 'codex', 'acct-a')).toBe(false)

    const snap = await store.getSnapshot('local')
    expect(Object.keys(snap.series).sort()).toEqual([
      'local|claude|acct-a|session',
      'local|codex|acct-b|session',
      'local|codex|acct-b|weekly'
    ])
    store.stop()
  })

  it('recovers cleanly from corrupt JSON and never persists account emails', async () => {
    const filePath = createTempFile()
    writeFileSync(filePath, '{not valid json', 'utf-8')
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const store = new UsageReadingsStore(filePath, { now: () => BASE_MS, debounceMs: 10 })
    expect((await store.getSnapshot()).series).toEqual({})

    store.recordProviderLimits('local', {
      provider: 'antigravity',
      status: 'ok',
      updatedAt: BASE_MS,
      error: null,
      session: null,
      weekly: null,
      buckets: [
        {
          id: 'gemini-weekly',
          name: 'Gemini',
          usedPercent: 42,
          windowMinutes: 10080,
          resetsAt: BASE_MS + 2 * DAY_MS,
          resetDescription: '2d'
        }
      ],
      usageMetadata: {
        account: { id: 'agy-1', email: 'private@example.test' }
      }
    })

    await store.flush()
    store.stop()
    warnSpy.mockRestore()

    const raw = readFileSync(filePath, 'utf-8')
    expect(raw).not.toContain('private@example.test')
    expect(raw).toContain('local|antigravity|agy-1|gemini-weekly')
  })

  it('never persists Copilot usernames, merges system-default keys, prunes future points, and bounds same-second updates', async () => {
    const filePath = createTempFile()
    const nowSec = Math.floor(BASE_MS / 1000)
    const weeklyKey = buildUsageReadingSeriesKey('local', 'codex', 'default', 'weekly')
    writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        series: {
          [weeklyKey]: {
            windowMinutes: 10080,
            points: [[nowSec + 3600, 90, null]]
          }
        }
      }),
      'utf-8'
    )

    let nowMs = BASE_MS
    const store = new UsageReadingsStore(filePath, { now: () => nowMs, debounceMs: 5_000 })
    await store.getSnapshot()

    // Copilot username in usageMetadata.account.id must map to default, never the login.
    store.recordProviderLimits('local', {
      provider: 'copilot',
      status: 'ok',
      updatedAt: nowMs,
      error: null,
      session: null,
      weekly: null,
      monthly: { usedPercent: 30, windowMinutes: 43200, resetsAt: null, resetDescription: null },
      usageMetadata: { account: { id: 'octocat-private', email: null } }
    })

    // Future point was pruned on load, so current reading succeeds; active null + inactive system-default share one series.
    store.recordProviderLimits(
      'local',
      makeCodexLimits({ updatedAt: nowMs, sessionUsed: 10, weeklyUsed: 25, accountId: null })
    )
    // Same-second overwrite replaces instead of growing unboundedly.
    store.recordProviderLimits(
      'local',
      makeCodexLimits({ updatedAt: nowMs, sessionUsed: 12, weeklyUsed: 28, accountId: null })
    )
    // Inactive system-default key merges into the same 'default' series.
    nowMs += 60_000
    store.recordProviderLimits(
      'local',
      makeCodexLimits({ updatedAt: nowMs, sessionUsed: 15, weeklyUsed: 32 }),
      'codex-system-default'
    )

    // Synchronous stop() flushes pending uncommitted writes.
    store.stop()

    const raw = readFileSync(filePath, 'utf-8')
    expect(raw).not.toContain('octocat-private')
    expect(raw).toContain('local|copilot|default|monthly')
    const parsed = parseUsageReadingsSnapshot(JSON.parse(raw))
    expect(parsed?.snapshot.series[weeklyKey]?.points).toEqual([
      [nowSec, 28, expect.any(Number)],
      [nowSec + 60, 32, expect.any(Number)]
    ])
  })

  it('thins a full series to the cap without shortening its history or losing a reset', () => {
    const windowSec = 5 * 3600
    const startSec = Math.floor(BASE_MS / 1000) - 7 * 24 * 3600
    const points: UsageReadingPoint[] = []
    for (let t = startSec; t < startSec + 7 * 24 * 3600; t += 600) {
      const windowEnd = startSec + Math.ceil((t - startSec + 1) / windowSec) * windowSec
      points.push([t, Math.round(((t - (windowEnd - windowSec)) / windowSec) * 90), windowEnd])
    }
    const resets = (pts: readonly UsageReadingPoint[]) =>
      pts
        .filter((p, i) => i > 0 && hasUsageReadingResetChanged(pts[i - 1][2], p[2]))
        .map((p) => p[2])
    const key = buildUsageReadingSeriesKey(
      LOCAL_USAGE_READINGS_HOST_ID,
      'claude',
      'acct',
      'session'
    )

    const parsed = parseUsageReadingsSnapshot({
      version: 1,
      series: { [key]: { windowMinutes: 300, points } }
    })
    const kept = parsed!.snapshot.series[key].points

    expect(points.length).toBeGreaterThan(MAX_POINTS_PER_SERIES)
    expect(kept.length).toBeLessThanOrEqual(MAX_POINTS_PER_SERIES)
    expect(kept[0]).toEqual(points[0])
    expect(kept.at(-1)).toEqual(points.at(-1))
    expect(resets(kept)).toEqual(resets(points))

    // A reset time that comes and goes is not a reset, so it never defeats thinning.
    const blinking = points.map(([t, used, r], i): UsageReadingPoint => [t, used, i % 2 ? null : r])
    const thinned = parseUsageReadingsSnapshot({
      version: 1,
      series: { [key]: { windowMinutes: 300, points: blinking } }
    })!.snapshot.series[key].points
    expect(thinned.length).toBeLessThan(MAX_POINTS_PER_SERIES)
    expect(thinned[0]).toEqual(blinking[0])
    expect(thinned.at(-1)).toEqual(blinking.at(-1))
  })

  it('thins unchanged usage across a disappearing reset timestamp', () => {
    const start = 1_800_000_000
    const points: UsageReadingPoint[] = [
      [start, 50, null],
      [start + 60, 50, start + 90],
      [start + 120, 50, null],
      [start + 121, 50, null],
      ...Array.from({ length: 397 }, (_, i): UsageReadingPoint => [start + 300 + i * 180, 50, null])
    ]

    expect(thinUsageReadingPoints(points).slice(0, 2)).toEqual([
      [start, 50, null],
      [start + 121, 50, null]
    ])
  })

  it('keeps both sides of a usage drop when the recent boundary repeats a timestamp', () => {
    const start = 1_800_000_000
    const points = Array.from({ length: 401 }, (_, i): UsageReadingPoint => {
      const offset = i <= 300 ? Math.max(i, 4 * (i - 3)) : 1188 + i - 301
      return [start + offset, i <= 1 ? 70 : 0, null]
    })

    const kept = thinUsageReadingPoints(points)

    expect(kept).toHaveLength(400)
    expect(kept.slice(0, 3)).toEqual([
      [start, 70, null],
      [start + 1, 70, null],
      [start + 2, 0, null]
    ])
  })

  it('never leaves a removed account on disk when the app quits before the first load', () => {
    const filePath = createTempFile()
    const key = buildUsageReadingSeriesKey('local', 'codex', 'acct-gone', 'weekly')
    const nowSec = Math.floor(BASE_MS / 1000)
    writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        series: { [key]: { windowMinutes: 10080, points: [[nowSec, 40, null]] } }
      }),
      'utf-8'
    )
    const store = new UsageReadingsStore(filePath, { now: () => BASE_MS })
    store.deleteAccount('local', 'codex', 'acct-gone')
    store.stop()
    expect(readFileSync(filePath, 'utf-8')).not.toContain('acct-gone')
  })
})
