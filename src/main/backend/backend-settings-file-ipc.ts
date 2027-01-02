import { BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL } from '#shared/backend/backend-control-lane'
import { settingsFileFor } from '../settings-file/settings-file-startup'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  onSettingsFileApplied,
  onSettingsFileStatusChanged,
  readSettingsFileStatus
} from '../settings-file/settings-file-ipc'
import type { RegisterBackendDesktopStateIpcOptions } from './backend-desktop-state-ipc-registration'

export function registerBackendSettingsFileIpc(
  opts: RegisterBackendDesktopStateIpcOptions,
  applySideEffects: (args: {
    store: RegisterBackendDesktopStateIpcOptions['store']
    sanitizedArgs: Partial<GlobalSettings>
    before: GlobalSettings
    result: GlobalSettings
  }) => Promise<void>
): () => void {
  const { registrar, store, hasLiveDesktopRenderer, hostSend } = opts
  registrar.handle('settings:file-status', (_event, args?: { create?: unknown }) =>
    readSettingsFileStatus(store, args)
  )
  const unsubscribeStatus = onSettingsFileStatusChanged(store, (status) => {
    if (hasLiveDesktopRenderer()) {
      void hostSend(null, 'settings:file-status-changed', [status])
    }
  })
  const unsubscribeApplied = onSettingsFileApplied(store, ({ updates, before, result }) =>
    applySideEffects({ store, sanitizedArgs: updates, before, result })
  )
  const refresh = () =>
    void settingsFileFor(store)
      ?.refresh()
      .catch(() => {})
  registrar.on(BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL, refresh)
  return () => {
    registrar.removeListener?.(BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL, refresh)
    unsubscribeStatus?.()
    unsubscribeApplied?.()
  }
}
