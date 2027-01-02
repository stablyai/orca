import type { UsageProvider } from '../provider-lifecycle/usage-provider-contract'
import { scanDshUsageFilesViaWorker } from '../scan-worker/usage-scan-worker-spawn'
import type { DshUsageDailyAggregate, DshUsageSession } from './types'

export const DSH_USAGE_SCHEMA_VERSION = 2

export const dshUsageProvider = {
  id: 'dsh',
  label: 'DeepSeek Harness',
  schemaVersion: DSH_USAGE_SCHEMA_VERSION,
  scan: scanDshUsageFilesViaWorker
} satisfies UsageProvider<DshUsageSession, DshUsageDailyAggregate>
