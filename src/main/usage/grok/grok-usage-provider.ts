import type { UsageProvider } from '../provider-lifecycle/usage-provider-contract'
import { scanGrokUsageFilesViaWorker } from '../scan-worker/usage-scan-worker-spawn'
import type { GrokUsageDailyAggregate, GrokUsageSession } from './types'

// Reconcile late prompt IDs and matching ledger totals in previously cached sessions.
export const GROK_USAGE_SCHEMA_VERSION = 3

export const grokUsageProvider = {
  id: 'grok',
  label: 'Grok Build',
  schemaVersion: GROK_USAGE_SCHEMA_VERSION,
  scan: scanGrokUsageFilesViaWorker
} satisfies UsageProvider<GrokUsageSession, GrokUsageDailyAggregate>
