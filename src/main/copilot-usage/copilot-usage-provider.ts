import type { UsageProvider } from '../usage/provider-lifecycle/usage-provider-contract'
import { scanCopilotUsageDatabasesViaWorker } from '../usage/scan-worker/usage-scan-worker-spawn'
import type { CopilotUsageDailyAggregate, CopilotUsageSession } from './types'

// v7: identity fingerprints and content-keyed ownership for rows without an event_id.
export const COPILOT_USAGE_SCHEMA_VERSION = 7

export const copilotUsageProvider = {
  id: 'copilot',
  label: 'GitHub Copilot',
  schemaVersion: COPILOT_USAGE_SCHEMA_VERSION,
  scan: scanCopilotUsageDatabasesViaWorker
} satisfies UsageProvider<CopilotUsageSession, CopilotUsageDailyAggregate>
