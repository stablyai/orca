import { defineFixture } from '../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { UsageHistoryRow } from '../../../../shared/usage-history-types'
import {
  emptyClaudeAccountsState,
  emptyCodexAccountsState
} from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { UsageOverviewPane } from './UsageOverviewPane'

const cached: UsageHistoryRow[] = [
  {
    provider: 'codex',
    day: '2026-12-04',
    sessionId: 'recorded-session',
    accountId: null,
    model: 'gpt-5.5',
    projectKey: 'application',
    projectLabel: 'Application',
    inOrca: true,
    activityCount: 12,
    newInputTokens: 200_000,
    cacheReadTokens: 700_000,
    cacheWriteTokens: 0,
    outputTokens: 100_000,
    reasoningTokens: 0,
    totalTokens: 1_000_000,
    apiEquivalentCostUsd: null
  }
]

function setup(): void {
  Object.assign(window.api.claudeAccounts, { list: async () => emptyClaudeAccountsState() })
  Object.assign(window.api.codexAccounts, { list: async () => emptyCodexAccountsState() })
  for (const key of ['claudeUsage', 'codexUsage', 'openCodeUsage', 'museUsage'] as const) {
    const enabled = key === 'codexUsage'
    let scanning = false
    const state = () => ({
      enabled,
      isScanning: scanning,
      lastScanStartedAt: scanning ? Date.parse('2026-12-06T11:00:00Z') : null,
      lastScanCompletedAt: enabled ? Date.parse('2026-12-04T11:00:00Z') : null,
      lastScanError: null
    })
    Object.assign(window.api[key], {
      getSnapshot: async () => ({
        scanState: state(),
        history: enabled ? cached : [],
        historyToday: '2026-12-06'
      }),
      getScanState: async () => state(),
      refresh: () => {
        scanning = true
        return new Promise<never>(() => {})
      },
      onConnectionChanged: () => () => {}
    })
  }
}

export const updating = defineFixture({
  width: 760,
  store: { settings: { ...getDefaultSettings('/projects/application'), uiLanguage: 'en' } },
  setup,
  render: () => (
    <div className="@container p-6">
      <UsageOverviewPane ownerLabel="Local Mac" />
    </div>
  ),
  interact: async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 1_200))
  }
})
