import type { AppState } from '../../store/types'
import type {
  CopilotUsageScanState,
  CopilotUsageSnapshot
} from '../../../../shared/agent-usage/analytics/copilot-usage-types'
import type { MuseUsageSnapshot } from '../../../../shared/agent-usage/analytics/muse-usage-types'
import type { OpenCodeUsageSnapshot } from '../../../../shared/agent-usage/analytics/opencode-usage-types'
import { copilotUsageHostUnsupportedState } from '../../store/slices/usage/copilot-usage-host-support'
import { fixtureUsageDailyTokens, fixtureUsageScanState } from './usage-overview-pane-fixture-api'

const openCodeDaily = fixtureUsageDailyTokens(1, 14, 180_000)
const museDaily = fixtureUsageDailyTokens(3, 10, 42_000)
const copilotDaily = fixtureUsageDailyTokens(6, 12, 95_000)

function openCodeSnapshot(): OpenCodeUsageSnapshot {
  const scanState = fixtureUsageScanState({ enabled: true, hasData: true }, 'hasAnyOpenCodeData')
  const totalTokens = openCodeDaily.reduce((sum, row) => sum + row.totalTokens, 0)
  return {
    scanState,
    summary: {
      scope: 'orca',
      range: '30d',
      sessions: 12,
      events: 48,
      inputTokens: Math.round(totalTokens * 0.55),
      cachedInputTokens: Math.round(totalTokens * 0.12),
      outputTokens: Math.round(totalTokens * 0.33),
      reasoningOutputTokens: 6_400,
      totalTokens,
      estimatedCostUsd: 8.4,
      topModel: 'fixture-opencode-model',
      topProject: 'fixture-demo-app',
      hasAnyOpenCodeData: true
    },
    daily: openCodeDaily,
    modelBreakdown: [],
    projectBreakdown: [],
    recentSessions: []
  }
}

function museSnapshot(): MuseUsageSnapshot {
  const scanState = fixtureUsageScanState({ enabled: true, hasData: true }, 'hasAnyMuseData')
  const totalTokens = museDaily.reduce((sum, row) => sum + row.totalTokens, 0)
  return {
    scanState,
    summary: {
      scope: 'orca',
      range: '30d',
      sessions: 6,
      events: 22,
      inputTokens: Math.round(totalTokens * 0.6),
      cachedInputTokens: Math.round(totalTokens * 0.1),
      outputTokens: Math.round(totalTokens * 0.3),
      reasoningOutputTokens: 0,
      totalTokens,
      estimatedCostUsd: null,
      topModel: 'fixture-muse-model',
      topProject: 'fixture-demo-app',
      hasAnyMuseData: true
    },
    daily: museDaily,
    modelBreakdown: [],
    projectBreakdown: [],
    recentSessions: []
  }
}

function copilotBaselineScanState(): CopilotUsageScanState {
  return copilotUsageHostUnsupportedState()
}

function copilotSnapshot(enabled: boolean): CopilotUsageSnapshot {
  if (!enabled) {
    return {
      scanState: copilotBaselineScanState(),
      summary: {
        scope: 'orca',
        range: '30d',
        sessions: 0,
        events: 0,
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningOutputTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: null,
        hasUnpricedModels: false,
        topModel: null,
        topProject: null,
        hasAnyCopilotData: false
      },
      daily: [],
      modelBreakdown: [],
      projectBreakdown: [],
      recentSessions: []
    }
  }
  const scanState = fixtureUsageScanState({ enabled: true, hasData: true }, 'hasAnyCopilotData')
  const totalTokens = copilotDaily.reduce((sum, row) => sum + row.totalTokens, 0)
  return {
    scanState,
    summary: {
      scope: 'orca',
      range: '30d',
      sessions: 9,
      events: 31,
      inputTokens: Math.round(totalTokens * 0.52),
      cachedInputTokens: Math.round(totalTokens * 0.18),
      outputTokens: Math.round(totalTokens * 0.3),
      reasoningOutputTokens: 3_200,
      totalTokens,
      estimatedCostUsd: 4.2,
      hasUnpricedModels: false,
      topModel: 'gpt-4.1',
      topProject: 'fixture-demo-app',
      hasAnyCopilotData: true
    },
    daily: copilotDaily,
    modelBreakdown: [],
    projectBreakdown: [],
    recentSessions: []
  }
}

function idleProviderStore(
  prefix: 'claude' | 'codex',
  hasDataKey: 'hasAnyClaudeData' | 'hasAnyCodexData'
): Partial<AppState> {
  const scanState = fixtureUsageScanState({ enabled: false, hasData: false }, hasDataKey)
  return {
    [`${prefix}UsageFailure`]: null,
    [`${prefix}UsageScanState`]: scanState,
    [`${prefix}UsageSummary`]: null,
    [`${prefix}UsageDaily`]: [],
    [`${prefix}UsageModelBreakdown`]: [],
    [`${prefix}UsageProjectBreakdown`]: [],
    [`${prefix}UsageRecentSessions`]: []
  } as Partial<AppState>
}

function snapshotProviderStore(
  prefix: 'openCode' | 'muse' | 'copilot',
  snapshot: OpenCodeUsageSnapshot | MuseUsageSnapshot | CopilotUsageSnapshot
): Partial<AppState> {
  return {
    [`${prefix}UsageFailure`]: null,
    [`${prefix}UsageScanState`]: snapshot.scanState,
    [`${prefix}UsageSummary`]: snapshot.summary,
    [`${prefix}UsageDaily`]: snapshot.daily,
    [`${prefix}UsageModelBreakdown`]: snapshot.modelBreakdown,
    [`${prefix}UsageProjectBreakdown`]: snapshot.projectBreakdown,
    [`${prefix}UsageRecentSessions`]: snapshot.recentSessions,
    [`${prefix}UsageScope`]: snapshot.summary.scope,
    [`${prefix}UsageRange`]: snapshot.summary.range
  } as Partial<AppState>
}

export function usageOverviewCopilotFixturePack(copilotEnabled: boolean): {
  store: Partial<AppState>
  apis: {
    openCode: OpenCodeUsageSnapshot
    muse: MuseUsageSnapshot
    copilot: CopilotUsageSnapshot
  }
} {
  const openCode = openCodeSnapshot()
  const muse = museSnapshot()
  const copilot = copilotSnapshot(copilotEnabled)
  const store: Partial<AppState> = {
    ...idleProviderStore('claude', 'hasAnyClaudeData'),
    ...idleProviderStore('codex', 'hasAnyCodexData'),
    ...snapshotProviderStore('openCode', openCode),
    ...snapshotProviderStore('muse', muse),
    ...snapshotProviderStore('copilot', copilot)
  }
  if (!copilotEnabled) {
    store.copilotUsageScanState = copilotBaselineScanState()
    store.copilotUsageSummary = null
    store.copilotUsageDaily = []
  }
  return {
    apis: { openCode, muse, copilot },
    store
  }
}
