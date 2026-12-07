import { describe, expect, it } from 'vitest'
import type { CopilotUsageScanState } from '../../../../shared/agent-usage/analytics/copilot-usage-types'
import { buildUsageOverview, formatUsageOverviewProviderList } from './usage-overview-model'
import type { UsageOverviewInput } from './usage-overview-types'

const tokenTotals = {
  inputTokens: 100,
  cachedInputTokens: 10,
  outputTokens: 20,
  reasoningOutputTokens: 0,
  totalTokens: 120
}

function copilotScanState(overrides: Partial<CopilotUsageScanState> = {}): CopilotUsageScanState {
  return {
    enabled: true,
    isScanning: false,
    lastScanStartedAt: 1,
    lastScanCompletedAt: 2,
    lastScanError: null,
    hasAnyCopilotData: true,
    ...overrides
  }
}

function input(copilot: Partial<UsageOverviewInput['copilot']> = {}): UsageOverviewInput {
  return {
    claude: { scanState: null, summary: null, daily: [] },
    codex: { scanState: null, summary: null, daily: [] },
    opencode: {
      scanState: {
        enabled: true,
        isScanning: false,
        lastScanStartedAt: 1,
        lastScanCompletedAt: 2,
        lastScanError: null,
        hasAnyOpenCodeData: true
      },
      summary: {
        scope: 'orca',
        range: '30d',
        sessions: 1,
        events: 1,
        ...tokenTotals,
        estimatedCostUsd: 1.5,
        topModel: null,
        topProject: null,
        hasAnyOpenCodeData: true
      },
      daily: []
    },
    muse: { scanState: null, summary: null, daily: [] },
    copilot: {
      scanState: copilotScanState(),
      summary: {
        scope: 'orca',
        range: '30d',
        sessions: 1,
        events: 1,
        ...tokenTotals,
        estimatedCostUsd: null,
        hasUnpricedModels: false,
        topModel: null,
        topProject: null,
        hasAnyCopilotData: true
      },
      daily: [],
      ...copilot
    }
  }
}

describe('buildUsageOverview', () => {
  it('aggregates priced Copilot cost into the overview total', () => {
    const overview = buildUsageOverview(
      input({
        summary: {
          scope: 'orca',
          range: '30d',
          sessions: 1,
          events: 1,
          ...tokenTotals,
          estimatedCostUsd: 0.5,
          hasUnpricedModels: false,
          topModel: null,
          topProject: null,
          hasAnyCopilotData: true
        }
      })
    )
    expect(overview.estimatedCostUsd).toBe(2)
    expect(overview.hasPartialCost).toBe(false)
    expect(overview.totalTokens).toBe(240)
  })

  it('omits Copilot when an older host does not support it', () => {
    const overview = buildUsageOverview(
      input({
        scanState: copilotScanState({ enabled: false, hostUnsupported: true }),
        summary: null
      })
    )
    expect(overview.providers.map((provider) => provider.id)).not.toContain('copilot')
    const labels = formatUsageOverviewProviderList(overview.providers, 'en')
    expect(labels).not.toMatch(/Copilot/i)
    expect(labels).toMatch(/OpenCode/)
  })
})
