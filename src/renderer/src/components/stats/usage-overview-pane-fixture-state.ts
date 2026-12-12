import type { AppState } from '../../store/types'
import type { MuseUsageSnapshot } from '../../../../shared/agent-usage/analytics/muse-usage-types'
import type { OpenCodeUsageSnapshot } from '../../../../shared/agent-usage/analytics/opencode-usage-types'
import type {
  QwenUsageScanState,
  QwenUsageSnapshot
} from '../../../../shared/agent-usage/analytics/qwen-usage-types'
import { qwenUsageHostUnsupportedState } from '../../store/slices/usage/qwen-usage-host-support'
import { fixtureUsageDailyTokens, fixtureUsageScanState } from './usage-overview-pane-fixture-api'

const openCodeDaily = fixtureUsageDailyTokens(30, 14, 180_000)
const museDaily = fixtureUsageDailyTokens(28, 10, 42_000)
const qwenDaily = fixtureUsageDailyTokens(25, 12, 95_000)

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

function qwenBaselineScanState(): QwenUsageScanState {
  return qwenUsageHostUnsupportedState()
}

function qwenSnapshot(enabled: boolean): QwenUsageSnapshot {
  if (!enabled) {
    return {
      scanState: qwenBaselineScanState(),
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
        hasAnyQwenData: false
      },
      daily: [],
      modelBreakdown: [],
      projectBreakdown: [],
      recentSessions: []
    }
  }
  const scanState = fixtureUsageScanState({ enabled: true, hasData: true }, 'hasAnyQwenData')
  const totalTokens = qwenDaily.reduce((sum, row) => sum + row.totalTokens, 0)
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
      estimatedCostUsd: 3.6,
      hasUnpricedModels: false,
      topModel: 'qwen3-coder-plus',
      topProject: 'fixture-demo-app',
      hasAnyQwenData: true
    },
    daily: qwenDaily,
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: template keys widen to string; each expands to a real `${prefix}Usage*` store field.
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
  prefix: 'openCode' | 'muse' | 'qwen',
  snapshot: OpenCodeUsageSnapshot | MuseUsageSnapshot | QwenUsageSnapshot
): Partial<AppState> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: template keys widen to string; each expands to a real `${prefix}Usage*` store field.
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

export function usageOverviewQwenFixturePack(qwenEnabled: boolean): {
  store: Partial<AppState>
  apis: {
    openCode: OpenCodeUsageSnapshot
    muse: MuseUsageSnapshot
    qwen: QwenUsageSnapshot
  }
} {
  const openCode = openCodeSnapshot()
  const muse = museSnapshot()
  const qwen = qwenSnapshot(qwenEnabled)
  const store: Partial<AppState> = {
    ...idleProviderStore('claude', 'hasAnyClaudeData'),
    ...idleProviderStore('codex', 'hasAnyCodexData'),
    ...snapshotProviderStore('openCode', openCode),
    ...snapshotProviderStore('muse', muse),
    ...snapshotProviderStore('qwen', qwen)
  }
  if (!qwenEnabled) {
    store.qwenUsageScanState = qwenBaselineScanState()
    store.qwenUsageSummary = null
    store.qwenUsageDaily = []
  }
  return {
    apis: { openCode, muse, qwen },
    store
  }
}
