// Usage overview › provider card › a scan failure that quotes a long unbroken path.
import { defineFixture } from '../../component-fixtures/component-fixture'
import { ProviderUsageRow } from './usage-overview-sections'
import type { UsageProviderOverview } from './usage-overview-types'

const provider: UsageProviderOverview = {
  id: 'claude',
  label: 'Claude',
  enabled: true,
  isScanning: false,
  hasData: true,
  lastScanCompletedAt: Date.UTC(2026, 11, 13, 0, 15),
  lastScanError:
    "ENOENT: no such file or directory, open '/home/dev/.claude/projects/0123456789abcdef0123456789abcdef0123456789abcdef/usage.jsonl'",
  sessions: 42,
  activityLabel: 'turns',
  activityCount: 312,
  totalTokens: 1_240_000,
  newInputTokens: 620_000,
  outputTokens: 180_000,
  cacheTokens: 440_000,
  reasoningTokens: 0,
  estimatedCostUsd: 12.4,
  hasPartialCost: false,
  topModel: 'claude-opus-5-5',
  topProject: 'orca',
  activeDays: 9
}

export const disableAction = defineFixture({
  width: 360,
  render: () => (
    <div className="bg-background p-4">
      <ProviderUsageRow
        provider={{ ...provider, id: 'antigravity', label: 'Antigravity', lastScanError: null }}
        totalTokens={provider.totalTokens}
        onEnable={() => {}}
        onDisable={() => {}}
      />
    </div>
  )
})

export const scanErrorPath = defineFixture({
  width: 360,
  render: () => (
    <div className="bg-background p-4">
      <ProviderUsageRow
        provider={provider}
        totalTokens={provider.totalTokens}
        onEnable={() => {}}
      />
    </div>
  )
})
