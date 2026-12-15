import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  buildUsageWindowTrend,
  type UsageTrendAccountInput
} from '../../../../../shared/agent-usage/display/usage-trend'
import { UsageTrendChart } from './UsageTrendChart'

const NOW = new Date(2026, 11, 14, 12).getTime()
const HOUR = 3_600_000
const WEEK_MINUTES = 7 * 24 * 60

function weeklyChart(accounts: UsageTrendAccountInput[]): React.JSX.Element {
  const trend = buildUsageWindowTrend({
    hostId: 'local',
    provider: 'codex',
    readingWindowKey: 'weekly',
    windowMinutes: WEEK_MINUTES,
    display: 'used',
    nowMs: NOW,
    accounts,
    readings: null
  })
  return <UsageTrendChart trend={trend} display="used" wide ariaLabel="Weekly" />
}

function account(id: string, usedPercent: number, resetsInHours: number): UsageTrendAccountInput {
  return {
    id,
    label: `${id}@example.test`,
    usedPercent,
    resetsAt: NOW + resetsInHours * HOUR,
    updatedAt: NOW,
    stale: false
  }
}

export const nowNearStart = defineFixture({
  width: 560,
  render: () => weeklyChart([account('ada', 3, 7 * 24 - 4)])
})

export const nowNearEnd = defineFixture({
  width: 560,
  render: () => weeklyChart([account('ada', 80, 3)])
})
