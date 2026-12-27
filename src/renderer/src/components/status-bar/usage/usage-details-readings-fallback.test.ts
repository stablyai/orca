import { historyForOwner } from './usage-details-history'
import { describe, expect, it } from 'vitest'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { createEmptyRateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-state-factory'
import {
  buildUsageReadingSeriesKey,
  type UsageReadingsSnapshot
} from '#shared/agent-usage/rate-limits/usage-readings-types'
import {
  buildUsageDetailsSubmenuData,
  hasUsageDetailsChart
} from './usage-details-readings-fallback'
import { translate } from '@/i18n/i18n'
import {
  buildSingleProviderAccountRow,
  buildUsageDetailsSection,
  type UsageDetailsWindowPool
} from './usage-details-model'
import { buildWindowElapsedTip } from './usage-window-elapsed-tip'
import { hydrateLimitsFromReadings } from './usage-details-history-fill'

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
        id: 'Gemini · Weekly',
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
  const charts = sections.filter(hasUsageDetailsChart)
  expect(charts.map(({ provider }) => provider)).toEqual(['antigravity'])
  expect(charts[0]?.accounts.map(({ id }) => id)).toEqual(['one', 'two'])
})

it('keeps the newest number a machine sent once it is offline, over the week read before it', () => {
  const window = (usedPercent: number) => ({
    usedPercent,
    windowMinutes: 300,
    resetsAt: NOW_MS + HOUR_SEC * 1000,
    resetDescription: null
  })
  const sent: ProviderRateLimits = {
    provider: 'codex',
    session: window(41),
    weekly: null,
    updatedAt: NOW_MS - 60_000,
    error: null,
    status: 'ok'
  }
  const lost: ProviderRateLimits = {
    ...sent,
    session: null,
    updatedAt: 0,
    status: 'error',
    error: 'offline',
    usageMetadata: { unverifiableOwner: true }
  }
  const accounts = { accounts: [], activeAccountId: null }
  const [section] = buildUsageDetailsSubmenuData({
    providers: [lost],
    ownerUsage: {
      owner: null,
      accounts: {
        claude: accounts,
        codex: accounts,
        rateLimits: createEmptyRateLimitState({ codex: sent })
      },
      remoteOwner: null,
      remoteUnreachable: true,
      rateLimits: createEmptyRateLimitState({ codex: lost }),
      refreshRemote: null
    },
    codexInfo: {
      rosterKnown: true,
      group: {
        targets: [
          {
            id: 'team',
            name: 'team',
            active: true,
            runtimeTarget: { runtime: 'host' }
          }
        ]
      },
      inactiveAccounts: []
    },
    claudeInfo: { rosterKnown: false, inactiveAccounts: [] },
    display: 'used',
    hostId: 'local',
    readings: {
      version: 1,
      series: {
        [buildUsageReadingSeriesKey('local', 'codex', 'team', 'session')]: {
          windowMinutes: 300,
          points: [[NOW_SEC - 1440, 36, NOW_SEC + HOUR_SEC]]
        }
      }
    },
    now: NOW_MS,
    t: (_key, fallback) => fallback
  }).sections
  expect(section.accounts[0].windows).toMatchObject([
    { usedPercent: 41, updatedAt: NOW_MS - 60_000 }
  ])
})

it('chooses the limit an agent opens on from live numbers, not from stored ones', () => {
  const row = (id: string, fiveHour: number, weekly: number, readAt?: number) => ({
    id,
    label: id,
    sub: null,
    active: id === 'live',
    status: 'ok' as const,
    updatedAt: readAt ?? NOW_MS,
    stale: false,
    windows: [
      { key: '5-hour', used: fiveHour, windowMinutes: 300 },
      { key: 'Weekly', used: weekly, windowMinutes: 10_080 }
    ].map(({ key, used, windowMinutes }) => ({
      key,
      readingWindowKey: key,
      label: key,
      usedPercent: used,
      windowMinutes,
      resetsAt: NOW_MS + HOUR_SEC * 1000,
      updatedAt: readAt
    }))
  })
  const claude: ProviderRateLimits = {
    provider: 'claude',
    session: null,
    weekly: null,
    updatedAt: NOW_MS,
    error: null,
    status: 'ok'
  }
  const rows = [row('live', 31, 13), row('stored', 5, 90, NOW_MS - HOUR_SEC * 1000)]
  expect(buildUsageDetailsSection(claude, rows, 'used', NOW_MS).liveWindowKey).toBe('5-hour')
})

describe('buildSingleProviderAccountRow', () => {
  it('labels a single login with the identity its reading reports, never an opaque Antigravity id', () => {
    const reading = (
      provider: ProviderRateLimits['provider'],
      account?: { id: string | null; email: string | null }
    ): ProviderRateLimits => ({
      provider,
      status: 'ok',
      session: null,
      weekly: {
        usedPercent: 40,
        windowMinutes: 10_080,
        resetsAt: NOW_MS + HOUR_SEC * 1000,
        resetDescription: null
      },
      planType: 'pro',
      updatedAt: NOW_MS,
      error: null,
      usageMetadata: account ? { account } : undefined
    })
    const label = (limits: ProviderRateLimits) =>
      buildSingleProviderAccountRow(limits, NOW_MS).label
    expect(label(reading('copilot', { id: 'octo-dev', email: null }))).toBe('octo-dev')
    expect(label(reading('grok', { id: null, email: 'jo@example.test' }))).toBe('jo@example.test')
    expect(label(reading('antigravity', { id: 'opaque-123', email: null }))).toBe('')
    expect(label(reading('cursor'))).toBe('')
  })
})

describe('buildWindowElapsedTip', () => {
  it('gives three short lines whose numbers never contradict the verdict', () => {
    const wp = (
      windowMinutes: number,
      usedPercent: number,
      estimate: UsageDetailsWindowPool['estimate']
    ): UsageDetailsWindowPool => ({
      key: 'w',
      readingWindowKey: 'w',
      label: 'w',
      windowMinutes,
      totalAccounts: 1,
      estimate,
      pool: {
        count: 1,
        pooledUsedPercent: usedPercent,
        pooledRemainingPercent: 100 - usedPercent,
        displayedPercent: 100 - usedPercent,
        meanElapsedShare: 0.402,
        soonestResetAt: null,
        oldestUpdatedAt: NOW_MS,
        segments: []
      }
    })
    const tip = (pool: UsageDetailsWindowPool, loading = false) =>
      buildWindowElapsedTip({
        wp: pool,
        elapsedShare: 0.402,
        loading,
        now: NOW_MS,
        intlLocale: 'en-US',
        t: translate
      })
    const fast = tip(wp(300, 40.4, { kind: 'out', at: NOW_MS + 2 * HOUR_SEC * 1000 }))
    expect(fast?.verdict).toBe('Running fast')
    expect(fast?.facts).toBe('40% of the 5-hour window passed · 41% used')
    expect(fast?.outcome).toMatch(/^Runs out /)
    expect(tip(wp(10_080, 25, { kind: 'lasts' }))).toEqual({
      verdict: 'On track',
      facts: '40% of the week passed · 25% used',
      outcome: 'Lasts until the reset'
    })
    expect(tip(wp(10_080, 60, { kind: 'out', at: NOW_MS }), true)).toEqual({
      verdict: null,
      facts: '40% of the week passed · 60% used',
      outcome: null
    })
  })
})

it('rejects a late history reply from another machine even when both store local series', () => {
  const reply: { owner: string; snapshot: UsageReadingsSnapshot } = {
    owner: 'a',
    snapshot: {
      version: 1,
      series: {
        'local|claude|default|weekly': { windowMinutes: 10080, points: [[NOW_SEC, 77, null]] }
      }
    }
  }
  expect(historyForOwner(reply, 'b')).toBeNull()
  expect(historyForOwner(reply, 'a')?.snapshot).toBe(reply.snapshot)
})

it('keeps a saved percentage after reset out of the current account pool and forecast', () => {
  const codex: ProviderRateLimits = {
    provider: 'codex',
    status: 'ok',
    updatedAt: NOW_MS,
    error: null,
    session: null,
    weekly: {
      windowMinutes: 10080,
      usedPercent: 100,
      resetsAt: NOW_MS + 3600000,
      resetDescription: null
    }
  }
  const {
    sections: [section]
  } = buildUsageDetailsSubmenuData({
    providers: [codex],
    ownerUsage: {
      owner: null,
      accounts: null,
      remoteOwner: null,
      rateLimits: createEmptyRateLimitState({ codex }),
      refreshRemote: null
    },
    codexInfo: {
      rosterKnown: true,
      group: {
        targets: ['live', 'saved'].map((id) => ({
          id,
          name: id,
          active: id === 'live',
          runtimeTarget: { runtime: 'host' }
        }))
      },
      inactiveAccounts: []
    },
    claudeInfo: { rosterKnown: false, inactiveAccounts: [] },
    display: 'used',
    hostId: 'local',
    now: NOW_MS,
    t: translate,
    readings: {
      version: 1,
      series: {
        'local|codex|saved|weekly': {
          windowMinutes: 10080,
          points: [[NOW_SEC - 7200, 41, NOW_SEC - 3600]]
        }
      }
    }
  })
  expect(section.accounts[1]).toMatchObject({
    lastPeriod: { usedPercent: 41, updatedAt: NOW_MS - 7200000 },
    windows: []
  })
  expect(section.pools[0]).toMatchObject({
    pool: { count: 1, pooledUsedPercent: 100 },
    estimate: { kind: 'limit' }
  })
})
