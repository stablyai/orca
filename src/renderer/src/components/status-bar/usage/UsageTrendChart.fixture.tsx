import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  buildUsageReadingSeriesKey,
  type UsageReadingsSnapshot
} from '../../../../../shared/agent-usage/rate-limits/usage-readings-types'
import { buildUsageWindowTrend } from '../../../../../shared/agent-usage/display/usage-trend'
import { UsageTrendChart } from './UsageTrendChart'

const NOW = new Date(2026, 11, 14, 12).getTime()
const HOUR = 3_600_000

type SeededAccount = {
  id: string
  used: number
  resetsInHours: number
  /** [hours ago, used %, reset hours from now] */
  readings: [number, number, number][]
}

function chart(accounts: SeededAccount[]): React.JSX.Element {
  const series: UsageReadingsSnapshot['series'] = {}
  for (const a of accounts) {
    series[buildUsageReadingSeriesKey('local', 'codex', a.id, 'weekly')] = {
      windowMinutes: 10_080,
      points: a.readings.map(([ago, used, resetIn]) => [
        Math.floor((NOW - ago * HOUR) / 1000),
        used,
        Math.floor((NOW + resetIn * HOUR) / 1000)
      ])
    }
  }
  const trend = buildUsageWindowTrend({
    hostId: 'local',
    provider: 'codex',
    readingWindowKey: 'weekly',
    windowMinutes: 10_080,
    display: 'used',
    nowMs: NOW,
    accounts: accounts.map((a) => ({
      id: a.id,
      label: a.id[0].toUpperCase() + a.id.slice(1),
      usedPercent: a.used,
      resetsAt: NOW + a.resetsInHours * HOUR,
      updatedAt: NOW,
      stale: false
    })),
    readings: { version: 1, series }
  })
  return <UsageTrendChart trend={trend} display="used" wide ariaLabel="Weekly" />
}

// One account through a whole week that reset 3 days ago.
const midRangeReset: SeededAccount = {
  id: 'ada',
  used: 30,
  resetsInHours: 4 * 24,
  readings: [
    [7 * 24 + 6, 40, -3 * 24],
    [6 * 24, 52, -3 * 24],
    [4 * 24, 75, -3 * 24],
    [3 * 24 + 2, 88, -3 * 24],
    [2 * 24, 12, 4 * 24],
    [24, 22, 4 * 24]
  ]
}

export const last7MidRangeReset = defineFixture({
  width: 560,
  render: () => chart([midRangeReset])
})

export const last7StaggeredResets = defineFixture({
  width: 560,
  render: () =>
    chart([
      midRangeReset,
      {
        id: 'ben',
        used: 15,
        resetsInHours: 6 * 24,
        readings: [
          [7 * 24 + 2, 70, -1 * 24],
          [4 * 24, 85, -1 * 24],
          [2 * 24, 92, -1 * 24],
          [12, 8, 6 * 24]
        ]
      },
      {
        id: 'cy',
        used: 60,
        resetsInHours: 24,
        readings: [
          [6 * 24 + 12, 5, 24],
          [4 * 24, 22, 24],
          [2 * 24, 41, 24],
          [12, 55, 24]
        ]
      }
    ])
})

export const last7FreshAccount = defineFixture({
  width: 560,
  render: () =>
    chart([
      midRangeReset,
      {
        id: 'dee',
        used: 9,
        resetsInHours: 7 * 24 - 20,
        readings: [
          [18, 2, 7 * 24 - 20],
          [6, 6, 7 * 24 - 20]
        ]
      }
    ])
})

export const last7ResetHover = defineFixture({
  width: 560,
  render: () => chart([midRangeReset]),
  interact: async (frame) => {
    const marker = frame.querySelector('[data-usage-trend-reset] circle')
    marker?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
})
