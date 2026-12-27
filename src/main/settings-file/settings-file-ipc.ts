import type { SettingsFileStatus } from '../../shared/settings/settings-file/settings-file-types'
import type { Store } from '../persistence/loading-store/store'
import type {
  SettingsFileAppliedListener,
  SettingsFileStatusListener
} from './settings-file-service'
import { settingsFileFor } from './settings-file-startup'

/** Answers after rereading the file, so the caller never sees a stale error. */
export async function readSettingsFileStatus(
  store: Store,
  args?: { create?: unknown }
): Promise<SettingsFileStatus | null> {
  const service = settingsFileFor(store)
  if (!service) {
    return null
  }
  await service.refresh()
  return args?.create === true ? service.ensureFile() : service.getStatus()
}

/** File edits skip `settings:set`, so its live effects are run here. */
export function onSettingsFileApplied(
  store: Store,
  apply: (change: Parameters<SettingsFileAppliedListener>[0]) => Promise<void>
): (() => void) | undefined {
  return settingsFileFor(store)?.onApplied((change) => {
    apply(change).catch((error: unknown) =>
      console.error('[settings-file] Failed to apply an edited setting:', error)
    )
  })
}

export function onSettingsFileStatusChanged(
  store: Store,
  listener: SettingsFileStatusListener
): (() => void) | undefined {
  return settingsFileFor(store)?.onStatusChanged(listener)
}
