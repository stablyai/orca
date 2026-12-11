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
  const scanState = {
    ...fixtureUsageScanState({ enabled: true, hasData: true }),
    hasAnyOpenCodeData: true
  }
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
  const scanState = {
    ...fixtureUsageScanState({ enabled: true, hasData: true }),
    hasAnyMuseData: true
  }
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
  const scanState = {
    ...fixtureUsageScanState({ enabled: true, hasData: true }),
    hasAnyCopilotData: true
  }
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

function idleUsageStore(): Partial<AppState> {
  const idle = fixtureUsageScanState({ enabled: false, hasData: false })
  return {
    claudeUsageFailure: null,
    claudeUsageScanState: { ...idle, hasAnyClaudeData: false },
    claudeUsageSummary: null,
    claudeUsageDaily: [],
    claudeUsageModelBreakdown: [],
    claudeUsageProjectBreakdown: [],
    claudeUsageRecentSessions: [],
    codexUsageFailure: null,
    codexUsageScanState: { ...idle, hasAnyCodexData: false },
    codexUsageSummary: null,
    codexUsageDaily: [],
    codexUsageModelBreakdown: [],
    codexUsageProjectBreakdown: [],
    codexUsageRecentSessions: []
  }
}

function snapshotUsageStore(
  openCode: OpenCodeUsageSnapshot,
  muse: MuseUsageSnapshot,
  copilot: CopilotUsageSnapshot
): Partial<AppState> {
  return {
    openCodeUsageFailure: null,
    openCodeUsageScanState: openCode.scanState,
    openCodeUsageSummary: openCode.summary,
    openCodeUsageDaily: openCode.daily,
    openCodeUsageModelBreakdown: openCode.modelBreakdown,
    openCodeUsageProjectBreakdown: openCode.projectBreakdown,
    openCodeUsageRecentSessions: openCode.recentSessions,
    openCodeUsageScope: openCode.summary.scope,
    openCodeUsageRange: openCode.summary.range,
    museUsageFailure: null,
    museUsageScanState: muse.scanState,
    museUsageSummary: muse.summary,
    museUsageDaily: muse.daily,
    museUsageModelBreakdown: muse.modelBreakdown,
    museUsageProjectBreakdown: muse.projectBreakdown,
    museUsageRecentSessions: muse.recentSessions,
    museUsageScope: muse.summary.scope,
    museUsageRange: muse.summary.range,
    copilotUsageFailure: null,
    copilotUsageScanState: copilot.scanState,
    copilotUsageSummary: copilot.summary,
    copilotUsageDaily: copilot.daily,
    copilotUsageModelBreakdown: copilot.modelBreakdown,
    copilotUsageProjectBreakdown: copilot.projectBreakdown,
    copilotUsageRecentSessions: copilot.recentSessions,
    copilotUsageScope: copilot.summary.scope,
    copilotUsageRange: copilot.summary.range
  }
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
    ...idleUsageStore(),
    ...snapshotUsageStore(openCode, muse, copilot)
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
