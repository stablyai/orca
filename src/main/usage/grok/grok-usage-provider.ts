import type { UsageProvider } from '../provider-lifecycle/usage-provider-contract'
import { scanGrokUsageFilesViaWorker } from '../scan-worker/usage-scan-worker-spawn'
import type { GrokUsageDailyAggregate, GrokUsageSession } from './types'

// Reparse snapshots that could span a completion without usage.
export const GROK_USAGE_SCHEMA_VERSION = 2

export const grokUsageProvider = {
  id: 'grok',
  label: 'Grok Build',
  schemaVersion: GROK_USAGE_SCHEMA_VERSION,
  scan: scanGrokUsageFilesViaWorker
} satisfies UsageProvider<GrokUsageSession, GrokUsageDailyAggregate>
