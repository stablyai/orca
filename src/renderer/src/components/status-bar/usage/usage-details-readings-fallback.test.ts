import { describe, expect, it } from 'vitest'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import {
  buildUsageReadingSeriesKey,
  type UsageReadingsSnapshot
} from '../../../../../shared/agent-usage/rate-limits/usage-readings-types'
import {
  buildUsageDetailsSubmenuData,
  hydrateLimitsFromReadings
} from './usage-details-readings-fallback'
import { hasUsageDetailsChart } from './usage-details-model'

const HOUR_SEC = 3600
const NOW_SEC = Math.floor(Date.UTC(2026, 4, 10, 12, 0, 0) / 1000)
const NOW_MS = NOW_SEC * 1000

describe('hydrateLimitsFromReadings', () => {
  it('rebuilds last known Codex/Claude windows and Antigravity buckets with historical updatedAt', () => {
    const snapshot: UsageReadingsSnapshot = {
      version: 1,
      series: {
        [buildUsageReadingSeriesKey('local', 'codex', 'hotel', 'weekly')]: {
          windowMinutes: 10_080,
          points: [
            [NOW_SEC - 4 * HOUR_SEC, 40, NOW_SEC + 48 * HOUR_SEC],
            [NOW_SEC - 1 * HOUR_SEC, 62, NOW_SEC + 48 * HOUR_SEC]
          ]
        },
        // Reset 18h ago, so it no longer describes hotel's session usage.
        [buildUsageReadingSeriesKey('local', 'codex', 'hotel', 'session')]: {
          windowMinutes: 300,
          points: [[NOW_SEC - 20 * HOUR_SEC, 95, NOW_SEC - 18 * HOUR_SEC]]
        },
        [buildUsageReadingSeriesKey('local', 'codex', 'default', 'weekly')]: {
          windowMinutes: 10_080,
          points: [[NOW_SEC - 2 * HOUR_SEC, 10, NOW_SEC + 48 * HOUR_SEC]]
        },
        [buildUsageReadingSeriesKey('local', 'antigravity', 'delta', 'Gemini · Weekly')]: {
          windowMinutes: 10_080,
          points: [[NOW_SEC - 3 * HOUR_SEC, 38, NOW_SEC + 72 * HOUR_SEC]]
        }
      }
    }

    const hotel = hydrateLimitsFromReadings('codex', 'hotel', 'local', snapshot, NOW_MS)
    expect(hotel).toMatchObject({
      provider: 'codex',
      status: 'ok',
      weekly: {
        usedPercent: 62,
        windowMinutes: 10_080,
        resetsAt: (NOW_SEC + 48 * HOUR_SEC) * 1000
      },
      updatedAt: (NOW_SEC - 1 * HOUR_SEC) * 1000
    })
    expect(hotel?.session).toBeNull()

    const sys = hydrateLimitsFromReadings('codex', 'system', 'local', snapshot, NOW_MS)
    expect(sys?.weekly?.usedPercent).toBe(10)

    const agy = hydrateLimitsFromReadings('antigravity', 'delta', 'local', snapshot, NOW_MS)
    expect(agy?.buckets).toEqual([
      {
        name: 'Gemini · Weekly',
        usedPercent: 38,
        windowMinutes: 10_080,
        resetsAt: (NOW_SEC + 72 * HOUR_SEC) * 1000,
        resetDescription: null
      }
    ])

    expect(hydrateLimitsFromReadings('codex', 'unknown', 'local', snapshot, NOW_MS)).toBeNull()
    expect(hydrateLimitsFromReadings('codex', 'hotel', 'local', null, NOW_MS)).toBeNull()
  })
})

it('keeps the saved account count and a balance-only section before the first readings', () => {
  const antigravity = {
    provider: 'antigravity',
    status: 'fetching',
    session: null,
    weekly: null,
    updatedAt: 0,
    error: null
  } as const
  const deepseek = { ...antigravity, provider: 'deepseek' } as const
  const antigravityRoster = [
    { accountId: 'one', email: 'one@example.test', active: true, rateLimits: null },
    { accountId: 'two', email: 'two@example.test', active: false, rateLimits: null }
  ]
  const emptyAccountInfo = { rosterKnown: false, inactiveAccounts: [] }
  const { sections } = buildUsageDetailsSubmenuData({
    providers: [antigravity, deepseek],
    ownerUsage: {
      owner: null,
      accounts: null,
      remoteOwner: null,
      rateLimits: createEmptyRateLimitState({ antigravity, deepseek }),
      refreshRemote: null
    },
    antigravityRoster,
    codexInfo: emptyAccountInfo,
    claudeInfo: emptyAccountInfo,
    display: 'remaining',
    hostId: 'local',
    readings: null,
    now: NOW_MS,
    t: (_key, fallback) => fallback
  })
  expect(
    sections.find((section) => section.provider === 'antigravity')?.accounts.map((row) => row.id)
  ).toEqual(['one', 'two'])
  expect(sections.filter(hasUsageDetailsChart).map((section) => section.provider)).toEqual([
    'antigravity'
  ])
})
