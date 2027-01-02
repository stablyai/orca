import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  buildUsageReadingSeriesKey,
  parseUsageReadingsSnapshot
} from '#shared/agent-usage/rate-limits/usage-readings-types'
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

  it('never promotes sub-100 readings to 100 when recording or parsing', async () => {
    let nowMs = BASE_MS
    const store = new UsageReadingsStore(createTempFile(), { now: () => nowMs, debounceMs: 5_000 })
    await store.getSnapshot()
    const resetMs = BASE_MS + 3 * HOUR_MS
    const rec = (usedPercent: number, offsetMs: number) => {
      nowMs = BASE_MS + offsetMs
      const session = { usedPercent, windowMinutes: 300, resetsAt: resetMs, resetDescription: null }
      const limits: ProviderRateLimits = {
        provider: 'claude',
        status: 'ok',
        updatedAt: nowMs,
        error: null,
        session,
        weekly: null
      }
      return store.recordProviderLimits('local', limits, 'acct-a')
    }

    const recorded = [rec(99.6, 0), rec(99.9, 60_000), rec(100, 120_000), rec(99.6, 180_000)]
    expect(recorded).toEqual([true, false, true, true])
    const key = buildUsageReadingSeriesKey('local', 'claude', 'acct-a', 'session')
    const [t, r] = [Math.floor(BASE_MS / 1000), Math.floor(resetMs / 1000)]
    expect((await store.getSnapshot('local')).series[key]?.points).toEqual([
      [t, 99, r],
      [t + 120, 100, r],
      [t + 180, 99, r]
    ])
    store.stop()

    const pts = [
      [t, 99.6, r],
      [t + 60, 100, r]
    ]
    const parsed = parseUsageReadingsSnapshot({
      version: 1,
      series: { [key]: { windowMinutes: 300, points: pts } }
    })
    expect(parsed?.snapshot.series[key]?.points).toEqual([
      [t, 99, r],
      [t + 60, 100, r]
    ])
  })
})
