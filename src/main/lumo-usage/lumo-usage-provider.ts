import type { UsageProvider } from '../usage/provider-lifecycle/usage-provider-contract'
import { scanTokenUsageFilesViaWorker } from '../usage/scan-worker/usage-scan-worker-spawn'
import type { LumoUsageDailyAggregate, LumoUsageSession } from './types'

export const lumoUsageProvider = {
  id: 'lumo',
  label: 'Lumo Code',
  schemaVersion: 1,
  scan: (worktrees, sourceCache) => scanTokenUsageFilesViaWorker('lumo', worktrees, sourceCache)
} satisfies UsageProvider<LumoUsageSession, LumoUsageDailyAggregate>
