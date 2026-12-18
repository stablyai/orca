import type { UsageProvider } from '../usage/provider-lifecycle/usage-provider-contract'
import { scanOmpUsageFilesViaWorker } from '../usage/scan-worker/usage-scan-worker-spawn'
import type { OmpUsageDailyAggregate, OmpUsageSession } from './types'

export const OMP_USAGE_SCHEMA_VERSION = 1

export const ompUsageProvider = {
  id: 'omp',
  label: 'OMP',
  schemaVersion: OMP_USAGE_SCHEMA_VERSION,
  scan: scanOmpUsageFilesViaWorker
} satisfies UsageProvider<OmpUsageSession, OmpUsageDailyAggregate>
