import type { UsageProvider } from '../usage/provider-lifecycle/usage-provider-contract'
import { scanPiUsageFilesViaWorker } from '../usage/scan-worker/usage-scan-worker-spawn'
import type { PiUsageDailyAggregate, PiUsageSession } from './types'

// Event-key ordinals and cost metrics require invalidating older caches.
export const PI_USAGE_SCHEMA_VERSION = 1

export const piUsageProvider = {
  id: 'pi',
  label: 'Pi',
  schemaVersion: PI_USAGE_SCHEMA_VERSION,
  scan: scanPiUsageFilesViaWorker
} satisfies UsageProvider<PiUsageSession, PiUsageDailyAggregate>
