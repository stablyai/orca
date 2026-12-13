import { buildUsageOverview } from './usage-overview-model'
import { UsageOverviewProviders } from './UsageOverviewProviders'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { createEmptyRateLimitState } from '../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { UsageOverviewPane } from './UsageOverviewPane'

const noop = (): void => {}
const observe = (): (() => void) => noop
const scan = {
  enabled: false,
  isScanning: false,
  lastScanStartedAt: null,
  lastScanCompletedAt: Date.now(),
  lastScanError: null
}
const rateLimits = createEmptyRateLimitState({
  mistralVibeAuthConfigured: true,
  mistralVibe: {
    provider: 'mistral-vibe',
    session: null,
    weekly: null,
    monthly: {
      usedPercent: 34,
      windowMinutes: 43200,
      resetsAt: Date.now() + 10 * 86400000,
      resetDescription: null
    },
    planType: 'Pro',
    status: 'ok',
    error: null,
    updatedAt: Date.now()
  }
})

export const withMistral = defineFixture({
  width: 720,
  store: {
    statsHost: { kind: 'local' },
    rateLimits,
    observeClaudeUsage: observe,
    observeCodexUsage: observe,
    observeOpenCodeUsage: observe,
    observeMuseUsage: observe,
    observeMistralVibeUsage: observe,
    mistralVibeUsageScanState: { ...scan, enabled: true, hasAnyMistralVibeData: true },
    claudeUsageScanState: { ...scan, enabled: true, hasAnyClaudeData: true },
    codexUsageScanState: { ...scan, hasAnyCodexData: false },
    openCodeUsageScanState: { ...scan, hasAnyOpenCodeData: false },
    museUsageScanState: { ...scan, hasAnyMuseData: false },
    claudeUsageSummary: {
      scope: 'all',
      range: 'all',
      sessions: 1,
      turns: 2,
      zeroCacheReadTurns: 0,
      inputTokens: 800,
      outputTokens: 200,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cacheReuseRate: 0,
      estimatedCostUsd: 0.01,
      hasUnpricedModels: false,
      topModel: 'Example model',
      topProject: null,
      hasAnyClaudeData: true
    }
  },
  setup: () => {
    window.api.runtime.call = async () => ({
      id: 'mistral-usage-fixture',
      ok: true,
      _meta: { runtimeId: 'fixture' },
      result: { rateLimits }
    })
  },
  interact: (frame) => {
    if (!frame.textContent?.includes('2 enabled - 2 with data')) {
      throw new Error('Overview must count both token providers')
    }
  },
  render: () => (
    <div className="settings-view-shell bg-background p-8">
      <UsageOverviewPane />
    </div>
  )
})

function ProvidersPreview({
  includeMistral = true
}: {
  includeMistral?: boolean
}): React.JSX.Element {
  const empty = { scanState: null, summary: null, daily: [] }
  const overview = buildUsageOverview({
    claude: {
      scanState: withMistral.store?.claudeUsageScanState ?? null,
      summary: withMistral.store?.claudeUsageSummary ?? null,
      daily: []
    },
    codex: empty,
    opencode: empty,
    muse: empty,
    mistralVibe: {
      ...empty,
      scanState: includeMistral ? (withMistral.store?.mistralVibeUsageScanState ?? null) : null
    }
  })
  if (!includeMistral) {
    overview.providers = overview.providers.filter((provider) => provider.id !== 'mistral-vibe')
  }
  return (
    <div className="settings-view-shell bg-background p-8">
      <UsageOverviewProviders
        overview={overview}
        knownProviders={{
          claude: true,
          codex: true,
          opencode: true,
          muse: true,
          'mistral-vibe': true
        }}
        onEnable={noop}
      />
    </div>
  )
}

export const providersWithMistral = defineFixture({
  ...withMistral,
  render: () => <ProvidersPreview />
})

// Reproduce the prior provider list for the PR's seeded before/after comparison.
export const providersBeforeMistral = defineFixture({
  width: 720,
  store: withMistral.store,
  setup: withMistral.setup,
  render: () => <ProvidersPreview includeMistral={false} />
})
