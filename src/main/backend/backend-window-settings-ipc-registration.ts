import type { BackendRuntimeCoreIpcHostParams } from '#shared/backend/backend-runtime-contract'
import { windowSettings } from '../ipc/settings/shared-settings-handlers'
import type { Store } from '../persistence/loading-store/store'

export function syncBackendWindowSettings(
  store: Store,
  notifyHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<void>
): () => void {
  const pushSettings = (): void => {
    const effective = windowSettings(store.getSettings())
    void notifyHost({ op: 'settingsSnapshot', settings: { ...effective } })
  }
  pushSettings()
  return store.onSettingsChanged?.(pushSettings)
}
