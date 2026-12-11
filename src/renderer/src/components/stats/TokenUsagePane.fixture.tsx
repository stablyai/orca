import { defineFixture } from '../../component-fixtures/component-fixture'
import { TokenUsagePane } from './TokenUsagePane'

const totals = {
  inputTokens: 8050,
  cachedInputTokens: 0,
  outputTokens: 375,
  reasoningOutputTokens: 0,
  totalTokens: 8425
}

export const antigravity = defineFixture({
  width: 980,
  store: {
    antigravityUsageRange: '7d',
    observeAntigravityUsage: () => () => {},
    antigravityUsageScanState: {
      enabled: true,
      isScanning: false,
      hasAnyAntigravityData: true,
      lastScanStartedAt: Date.UTC(2026, 10, 22),
      lastScanCompletedAt: Date.UTC(2026, 10, 22),
      lastScanError: null
    },
    antigravityUsageSummary: {
      ...totals,
      scope: 'orca',
      range: '7d',
      sessions: 1,
      events: 2,
      hasAnyAntigravityData: true,
      topModel: 'Gemini',
      topProject: 'Sample project'
    },
    antigravityUsageDaily: [{ ...totals, day: '2026-11-22' }],
    antigravityUsageModelBreakdown: [
      { ...totals, key: 'gemini', label: 'Gemini', sessions: 1, events: 2 }
    ],
    antigravityUsageProjectBreakdown: [
      { ...totals, key: 'project', label: 'Sample project', sessions: 1, events: 2 }
    ],
    antigravityUsageRecentSessions: [
      {
        ...totals,
        sessionId: 'sample',
        lastActiveAt: '2026-11-22T12:00:00Z',
        durationMinutes: 2,
        projectLabel: 'Sample project',
        model: 'Gemini',
        events: 2
      }
    ]
  },
  render: () => <TokenUsagePane provider="Antigravity" />
})
