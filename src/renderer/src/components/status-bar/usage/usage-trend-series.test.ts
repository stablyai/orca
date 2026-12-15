import { describe, expect, it } from 'vitest'
import { buildUsageWindowTrend } from '../../../../../shared/agent-usage/display/usage-trend'
import {
  buildUsageReadingSeriesKey,
  type UsageReadingsSnapshot
} from '../../../../../shared/agent-usage/rate-limits/usage-readings-types'
import {
  buildAccountColorOrder,
  buildUsageTrendAccountLines,
  findRingSegmentAtPoint,
  USAGE_ACCOUNT_CHART_DOT,
  USAGE_ACCOUNT_CHART_STROKE
} from './usage-trend-series'

const MIN = 60_000
const HOUR = 60 * MIN
const NOW = Date.UTC(2026, 4, 10, 12, 0, 0)

function makeReadings(
  entries: readonly { accountId: string; points: readonly [number, number][] }[]
): UsageReadingsSnapshot {
  const series: UsageReadingsSnapshot['series'] = {}
  const resetSec = Math.floor((NOW + 48 * HOUR) / 1000)
  for (const entry of entries) {
    const key = buildUsageReadingSeriesKey('local', 'codex', entry.accountId, 'weekly')
    series[key] = {
      windowMinutes: 10_080,
      points: entry.points.map(([hAgo, used]) => [
        Math.floor((NOW - hAgo * HOUR) / 1000),
        used,
        resetSec
      ])
    }
  }
  return { version: 1, series }
}

describe('buildUsageTrendAccountLines', () => {
  it('builds one line per active account in row order with chart-1..5 tokens and no projection', () => {
    const ids = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6']
    const trend = buildUsageWindowTrend({
      hostId: 'local',
      provider: 'codex',
      readingWindowKey: 'weekly',
      windowMinutes: 10_080,
      display: 'remaining',
      nowMs: NOW,
      accounts: ids.map((id, i) => ({
        id,
        label: `${id}@example.test`,
        usedPercent: 20 + i * 10,
        resetsAt: NOW + 48 * HOUR,
        updatedAt: NOW - 2 * MIN,
        stale: false
      })),
      readings: makeReadings(
        ids.map((id, i) => ({
          accountId: id,
          points: [
            [116, 2 + i],
            [60, 10 + i * 5],
            [4, 18 + i * 9]
          ]
        }))
      )
    })

    expect(trend.projection.length).toBeGreaterThan(0)

    const lines = buildUsageTrendAccountLines(trend, ids)
    expect(lines.map((l) => l.id)).toEqual(ids)
    expect(lines.map((l) => l.strokeClass)).toEqual([
      USAGE_ACCOUNT_CHART_STROKE[0],
      USAGE_ACCOUNT_CHART_STROKE[1],
      USAGE_ACCOUNT_CHART_STROKE[2],
      USAGE_ACCOUNT_CHART_STROKE[3],
      USAGE_ACCOUNT_CHART_STROKE[4],
      USAGE_ACCOUNT_CHART_STROKE[0]
    ])
    expect(lines.map((l) => l.dotClass)).toEqual([
      USAGE_ACCOUNT_CHART_DOT[0],
      USAGE_ACCOUNT_CHART_DOT[1],
      USAGE_ACCOUNT_CHART_DOT[2],
      USAGE_ACCOUNT_CHART_DOT[3],
      USAGE_ACCOUNT_CHART_DOT[4],
      USAGE_ACCOUNT_CHART_DOT[0]
    ])
    for (const line of lines) {
      expect(line.solidPoints.length).toBe(trend.samples.length)
      expect(line.solidPoints.at(-1)?.tMs).toBe(NOW)
      expect(line.solidPoints.every((p) => p.tMs <= NOW)).toBe(true)
    }
  })

  it('preserves row-index color tokens when an earlier account has no reading', () => {
    const rowIds = ['missing', 'ada', 'cy']
    const trend = buildUsageWindowTrend({
      hostId: 'local',
      provider: 'codex',
      readingWindowKey: 'weekly',
      windowMinutes: 10_080,
      display: 'used',
      nowMs: NOW,
      accounts: [
        {
          id: 'missing',
          label: 'missing@example.test',
          usedPercent: null,
          resetsAt: null,
          updatedAt: 0,
          stale: false
        },
        {
          id: 'ada',
          label: 'ada@example.test',
          usedPercent: 40,
          resetsAt: NOW + 48 * HOUR,
          updatedAt: NOW - 2 * MIN,
          stale: false
        },
        {
          id: 'cy',
          label: 'cy@example.test',
          usedPercent: 70,
          resetsAt: NOW + 48 * HOUR,
          updatedAt: NOW - 2 * MIN,
          stale: false
        }
      ],
      readings: makeReadings([
        { accountId: 'ada', points: [[110, 10]] },
        { accountId: 'cy', points: [[110, 25]] }
      ])
    })

    const lines = buildUsageTrendAccountLines(trend, rowIds)
    expect(lines.map((l) => [l.id, l.strokeClass, l.dotClass])).toEqual([
      ['ada', USAGE_ACCOUNT_CHART_STROKE[1], USAGE_ACCOUNT_CHART_DOT[1]],
      ['cy', USAGE_ACCOUNT_CHART_STROKE[2], USAGE_ACCOUNT_CHART_DOT[2]]
    ])

    const partialTrend = buildUsageWindowTrend({
      hostId: 'local',
      provider: 'codex',
      readingWindowKey: 'weekly',
      windowMinutes: 10_080,
      display: 'remaining',
      nowMs: NOW,
      accounts: [
        {
          id: 'missing',
          label: 'missing@example.test',
          usedPercent: null,
          resetsAt: null,
          updatedAt: 0,
          stale: false
        },
        {
          id: 'ada',
          label: 'ada@example.test',
          usedPercent: 40,
          resetsAt: NOW + 48 * HOUR,
          updatedAt: NOW - 2 * MIN,
          stale: false
        }
      ],
      readings: makeReadings([{ accountId: 'ada', points: [[110, 10]] }])
    })
    const partialLines = buildUsageTrendAccountLines(partialTrend, ['missing', 'ada'])
    expect(partialLines.map((l) => [l.id, l.strokeClass, l.dotClass])).toEqual([
      ['ada', USAGE_ACCOUNT_CHART_STROKE[1], USAGE_ACCOUNT_CHART_DOT[1]]
    ])
  })

  it('includes dotted origin points on day one and omits per-account lines for single-account trends', () => {
    const dayOneTrend = buildUsageWindowTrend({
      hostId: 'local',
      provider: 'claude',
      readingWindowKey: 'session',
      windowMinutes: 300,
      display: 'remaining',
      nowMs: NOW,
      accounts: [
        {
          id: 'mia',
          label: 'mia@example.test',
          usedPercent: 30,
          resetsAt: NOW + 150 * MIN,
          updatedAt: NOW - 2 * MIN,
          stale: false
        },
        {
          id: 'lee',
          label: 'lee@example.test',
          usedPercent: 60,
          resetsAt: NOW + 150 * MIN,
          updatedAt: NOW - 2 * MIN,
          stale: false
        }
      ],
      readings: { version: 1, series: {} }
    })

    const dayOneLines = buildUsageTrendAccountLines(dayOneTrend, ['mia', 'lee'])
    expect(dayOneLines).toHaveLength(2)
    expect(dayOneLines[0].dottedPoints).toEqual([
      { tMs: dayOneTrend.startMs, value: 100 },
      { tMs: NOW, value: 70 }
    ])
    expect(dayOneLines[1].dottedPoints).toEqual([
      { tMs: dayOneTrend.startMs, value: 100 },
      { tMs: NOW, value: 40 }
    ])

    const singleTrend = buildUsageWindowTrend({
      hostId: 'local',
      provider: 'opencode-go',
      readingWindowKey: 'weekly',
      windowMinutes: 10_080,
      display: 'remaining',
      nowMs: NOW,
      accounts: [
        {
          id: 'system',
          label: 'OpenCode Go',
          usedPercent: 34,
          resetsAt: NOW + 48 * HOUR,
          updatedAt: NOW - 2 * MIN,
          stale: false
        }
      ],
      readings: { version: 1, series: {} }
    })
    expect(buildUsageTrendAccountLines(singleTrend, ['system'])).toEqual([])
  })

  it('draws an account line only once its readings span the minimum history', () => {
    const account = (id: string) => ({
      id,
      label: `${id}@example.test`,
      usedPercent: 40,
      resetsAt: NOW + 48 * HOUR,
      updatedAt: NOW - 2 * MIN,
      stale: false
    })
    const trend = buildUsageWindowTrend({
      hostId: 'local',
      provider: 'codex',
      readingWindowKey: 'weekly',
      windowMinutes: 10_080,
      display: 'remaining',
      nowMs: NOW,
      accounts: [account('fresh'), account('seasoned')],
      readings: makeReadings([
        { accountId: 'fresh', points: [[2.9, 30]] },
        { accountId: 'seasoned', points: [[3, 20]] }
      ])
    })
    const lines = buildUsageTrendAccountLines(trend, ['fresh', 'seasoned'])
    expect(lines.map((l) => [l.id, l.solidPoints.length > 1])).toEqual([
      ['fresh', false],
      ['seasoned', true]
    ])
    expect(lines[0].solidPoints).toEqual([])
    expect(trend.projection.length).toBeGreaterThan(0)
  })
})

describe('findRingSegmentAtPoint', () => {
  const segments = [
    { id: 'ben', startDeg: 0, endDeg: 90 },
    { id: 'ada', startDeg: 90, endDeg: 210 }
  ]

  it('maps ring-band angles clockwise from 12 o’clock and returns null for center, outside, or empty track', () => {
    // 1:30 (45 deg) -> ben
    expect(findRingSegmentAtPoint(segments, 35, -35, 40, 60)).toBe('ben')
    // 4:00 (120 deg) -> ada
    expect(findRingSegmentAtPoint(segments, 43, 25, 40, 60)).toBe('ada')
    // 9:00 (270 deg) -> empty track past endDeg 210
    expect(findRingSegmentAtPoint(segments, -50, 0, 40, 60)).toBeNull()
    // Center hole (dist = 10 < 40)
    expect(findRingSegmentAtPoint(segments, 10, 0, 40, 60)).toBeNull()
    // Outside outer radius (dist = 70 > 60)
    expect(findRingSegmentAtPoint(segments, 70, 0, 40, 60)).toBeNull()
    // Full 360-degree single segment matches any angle in band
    expect(findRingSegmentAtPoint([{ id: 'full', startDeg: 0, endDeg: 360 }], -50, 0, 40, 60)).toBe(
      'full'
    )
  })
})

describe('buildAccountColorOrder', () => {
  it('assigns shade 0 (strongest) to the active account even when inactive accounts appear earlier', () => {
    expect(
      buildAccountColorOrder([
        { id: 'delta', active: false },
        { id: 'brennan', active: true },
        { id: 'other', active: false }
      ])
    ).toEqual(['brennan', 'delta', 'other'])
  })
})
