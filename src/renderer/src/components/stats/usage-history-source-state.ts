import type { UsageFailure } from '../../store/slices/usage/usage-provider-types'
import type { UsageHistoryProvider, UsageHistoryRow } from '../../../../shared/usage-history-types'

export type UsageHistorySource = {
  provider: UsageHistoryProvider
  status: 'loading' | 'ready' | 'unsupported' | 'error'
  enabled: boolean
  isScanning: boolean
  lastScanStartedAt?: number | null
  lastScanCompletedAt: number | null
  error: string | null
  failure?: UsageFailure | null
  historyToday?: string
  needsRescan?: boolean
  rows: UsageHistoryRow[]
}

export const USAGE_HISTORY_PROVIDERS: readonly UsageHistoryProvider[] = [
  'claude',
  'codex',
  'opencode',
  'muse'
]

export function createInitialUsageHistorySources(): UsageHistorySource[] {
  return USAGE_HISTORY_PROVIDERS.map((provider) => ({
    provider,
    status: 'loading',
    enabled: false,
    isScanning: false,
    lastScanCompletedAt: null,
    error: null,
    failure: null,
    rows: []
  }))
}
