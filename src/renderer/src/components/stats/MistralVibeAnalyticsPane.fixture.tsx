import { defineFixture } from '../../component-fixtures/component-fixture'
import { MistralVibeAnalyticsPane } from './MistralVibeAnalyticsPane'
import { MistralVibeUsageDetails } from './MistralVibeUsageDetails'

const totals = {
  estimatedCostUsd: 0.24,
  unpricedTokens: 0,
  inputTokens: 100000,
  cachedInputTokens: 80000,
  outputTokens: 20000,
  reasoningOutputTokens: 0,
  totalTokens: 120000
}
const daily = [
  { day: '2026-12-08', ...totals },
  { day: '2026-12-09', ...totals, unpricedTokens: 20000 }
]
const summary = {
  ...totals,
  estimatedCostUsd: 0.48,
  unpricedTokens: 20000,
  inputTokens: 200000,
  cachedInputTokens: 160000,
  outputTokens: 40000,
  totalTokens: 240000,
  scope: 'all' as const,
  range: '30d' as const,
  sessions: 2,
  events: 8,
  topModel: 'mistral-large',
  topProject: 'Example project',
  hasAnyMistralVibeData: true
}
const models = [{ key: 'mistral-large', label: 'mistral-large', ...summary }]
const projects = [{ key: 'example', label: 'Example project', ...summary }]
const sessions = [
  {
    sessionId: 'example',
    lastActiveAt: '2026-12-09T12:00:00Z',
    durationMinutes: 10,
    projectLabel: 'Example project',
    model: 'mistral-large',
    events: 4,
    ...totals
  }
]

export const populated = defineFixture({
  width: 720,
  store: {
    observeMistralVibeUsage: () => () => {},
    mistralVibeUsageScanState: {
      enabled: true,
      isScanning: false,
      lastScanStartedAt: null,
      lastScanCompletedAt: Date.parse('2026-12-09T12:00:00Z'),
      lastScanError: null,
      hasAnyMistralVibeData: true
    },
    mistralVibeUsageSummary: summary,
    mistralVibeUsageDaily: daily,
    mistralVibeUsageModelBreakdown: models,
    mistralVibeUsageProjectBreakdown: projects,
    mistralVibeUsageRecentSessions: sessions,
    mistralVibeUsageScope: 'all'
  },
  render: () => (
    <div className="settings-view-shell bg-background p-6">
      <MistralVibeAnalyticsPane />
    </div>
  )
})

export const details = defineFixture({
  width: 720,
  render: () => (
    <div className="settings-view-shell space-y-4 bg-background p-6">
      <MistralVibeUsageDetails
        daily={daily}
        summary={summary}
        modelBreakdown={models}
        projectBreakdown={projects}
        recentSessions={sessions}
      />
    </div>
  )
})

export const narrow = defineFixture({ ...populated, width: 390 })
