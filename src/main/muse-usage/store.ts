import { join } from 'node:path'
import type { UsageStoreHost } from '../usage/usage-store-host'
import { TokenUsageStore } from '../usage/reporting/token-usage/token-usage-store'
import { splitUsageCacheFileViaWorker } from '../usage/scan-worker/usage-scan-worker-spawn'
import { museUsageProvider } from './muse-usage-provider'
import { getDefaultMuseUsageState, normalizeMuseUsageState } from './persisted-state-normalization'
import type { MuseUsagePersistedState } from './types'

export class MuseUsageStore extends TokenUsageStore<MuseUsagePersistedState, 'hasAnyMuseData'> {
  constructor(host: UsageStoreHost) {
    super(host, {
      logTag: '[muse-usage]',
      resolveCacheFile: () => join(host.userDataPath, 'orca-muse-usage.json'),
      createDefaultState: getDefaultMuseUsageState,
      normalizeState: normalizeMuseUsageState,
      sourceKey: 'processedFiles',
      dataPresenceKey: 'hasAnyMuseData',
      scan: museUsageProvider.scan,
      splitCacheFile: splitUsageCacheFileViaWorker
    })
  }

  protected dataPresence(hasData: boolean) {
    return { hasAnyMuseData: hasData }
  }
}
