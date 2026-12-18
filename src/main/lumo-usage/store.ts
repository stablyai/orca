import { join } from 'node:path'
import { TokenUsageStore } from '../usage/reporting/token-usage/token-usage-store'
import { splitUsageCacheFileViaWorker } from '../usage/scan-worker/usage-scan-worker-spawn'
import type { UsageStoreHost } from '../usage/usage-store-host'
import { lumoUsageProvider } from './lumo-usage-provider'
import type { LumoUsagePersistedState } from './types'

function defaultLumoUsageState(enabled = false): LumoUsagePersistedState {
  return {
    schemaVersion: lumoUsageProvider.schemaVersion,
    worktreeFingerprint: null,
    processedFiles: [],
    sessions: [],
    dailyAggregates: [],
    scanState: {
      enabled,
      lastScanStartedAt: null,
      lastScanCompletedAt: null,
      lastScanError: null
    }
  }
}

export class LumoUsageStore extends TokenUsageStore<LumoUsagePersistedState, 'hasAnyLumoData'> {
  constructor(host: UsageStoreHost) {
    super(host, {
      logTag: '[lumo-usage]',
      resolveCacheFile: () => join(host.userDataPath, 'orca-lumo-usage.json'),
      createDefaultState: defaultLumoUsageState,
      normalizeState: (state) =>
        state.schemaVersion === lumoUsageProvider.schemaVersion &&
        Array.isArray(state.sessions) &&
        Array.isArray(state.dailyAggregates)
          ? state
          : defaultLumoUsageState(state.scanState.enabled),
      sourceKey: 'processedFiles',
      dataPresenceKey: 'hasAnyLumoData',
      scan: lumoUsageProvider.scan,
      splitCacheFile: splitUsageCacheFileViaWorker
    })
  }

  protected dataPresence(hasData: boolean) {
    return { hasAnyLumoData: hasData }
  }
}
