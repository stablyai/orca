import type { UsageProvider } from '../usage/provider-lifecycle/usage-provider-contract'
import { scanCopilotUsageFilesViaWorker } from '../usage/scan-worker/usage-scan-worker-spawn'
import type { CopilotUsageDailyAggregate, CopilotUsageSession } from './types'

export const COPILOT_USAGE_SCHEMA_VERSION = 1

export const copilotUsageProvider = {
  id: 'copilot',
  label: 'GitHub Copilot CLI',
  schemaVersion: COPILOT_USAGE_SCHEMA_VERSION,
  scan: scanCopilotUsageFilesViaWorker
} satisfies UsageProvider<CopilotUsageSession, CopilotUsageDailyAggregate>
