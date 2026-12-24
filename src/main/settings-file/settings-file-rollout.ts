import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import type { SettingsFileStatus } from '../../shared/settings/settings-file/settings-file-types'
import type { Store } from '../persistence/loading-store/store'
import {
  cachedRolloutConfig,
  loadCachedRolloutConfig,
  resolveRolloutFlag
} from '../updater/rollout/rollout-flags'

/** Fixed for this launch. `ORCA_SETTINGS_FILE` (1 or 0) overrides the rollout on one machine. */
export async function settingsFileEnabled(store: Pick<Store, 'getSettings'>): Promise<boolean> {
  const override = process.env.ORCA_SETTINGS_FILE
  if (override === '1' || override === '0') {
    return override === '1'
  }
  if (!hasAppEnvironment()) {
    return false
  }
  await loadCachedRolloutConfig()
  return resolveRolloutFlag('settings-file', {
    config: cachedRolloutConfig(),
    appVersion: getAppEnvironment().getVersion(),
    installId: store.getSettings().telemetry?.installId ?? null
  })
}

/** Gates the rollout: fixed values only, never a path, key or setting. */
export async function reportSettingsFile(status: SettingsFileStatus): Promise<void> {
  const { track } = await import('../telemetry/client')
  track('settings_file_status', {
    state: status.state,
    mistake: status.mistake !== undefined,
    write_failed: status.writeError !== undefined,
    changes_waiting: status.pendingCount > 0,
    has_invalid_keys: status.invalidKeys.length > 0,
    has_ignored_keys: status.ignoredKeys.length > 0
  })
}
