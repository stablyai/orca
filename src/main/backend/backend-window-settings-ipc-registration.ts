import type { BackendRuntimeCoreIpcHostParams } from '#shared/backend/backend-runtime-contract'
import { windowSettings } from '../ipc/settings/shared-settings-handlers'
import type { Store } from '../persistence/loading-store/store'

export function syncBackendWindowSettings(
  store: Store,
  notifyHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<void>
): () => void {
  const pushSettings = (initialSnapshot = false): void => {
    const effective = windowSettings(store.getSettings())
    const ui = initialSnapshot ? store.getUI() : undefined
    void notifyHost({
      op: 'settingsSnapshot',
      settings: { ...effective },
      updateUi: ui && {
        releaseChannelOverride: ui.releaseChannelOverride,
        lastUpdateCheckAt: ui.lastUpdateCheckAt,
        pendingUpdateNudgeId: ui.pendingUpdateNudgeId,
        dismissedUpdateNudgeId: ui.dismissedUpdateNudgeId
      }
    })
  }
  pushSettings(true)
  return store.onSettingsChanged?.(() => {
    pushSettings()
  })
}
