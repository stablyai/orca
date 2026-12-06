import type { UsageProvider } from '../usage/provider-lifecycle/usage-provider-contract'
import { scanCopilotUsageDatabasesViaWorker } from '../usage/scan-worker/usage-scan-worker-spawn'
import type { CopilotUsageDailyAggregate, CopilotUsageSession } from './types'

// v4: per-event long-context token subsets for Codex/Claude tiered list prices.
export const COPILOT_USAGE_SCHEMA_VERSION = 5

export const copilotUsageProvider = {
  id: 'copilot',
  label: 'GitHub Copilot',
  schemaVersion: COPILOT_USAGE_SCHEMA_VERSION,
  scan: scanCopilotUsageDatabasesViaWorker
} satisfies UsageProvider<CopilotUsageSession, CopilotUsageDailyAggregate>
