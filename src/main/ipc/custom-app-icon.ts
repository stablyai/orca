import { BrowserWindow, ipcMain } from 'electron'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import type { Store } from '../persistence/loading-store/store'
import {
  CUSTOM_APP_ICON_ID,
  type CustomAppIconImportResult
} from '../../shared/app-lifecycle/identity/app-icon'
import { translateMain } from '../i18n/main-i18n'
import { showSingleFlightOpenDialog } from './dialogs/single-flight-open-dialog'
import { applyAppIconAsync } from '../window/desktop-integration/app-icon-async'
import {
  CUSTOM_APP_ICON_FILE_EXTENSIONS,
  importCustomAppIcon,
  readCustomAppIconPreviewAsync,
  removeCustomAppIcon
} from '../window/desktop-integration/custom-app-icon'

export function registerCustomAppIconHandlers(
  store: Store,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle('appIcon:importCustom', async (event): Promise<CustomAppIconImportResult | null> => {
    const result = await showSingleFlightOpenDialog(
      {
        title: translateMain('native.dialog.pickAppIcon', 'Choose app icon'),
        properties: ['openFile'],
        filters: [
          {
            name: translateMain('native.dialog.appIconImage', 'App icon image'),
            extensions: CUSTOM_APP_ICON_FILE_EXTENSIONS
          }
        ]
      },
      BrowserWindow.fromWebContents(event.sender)
    )
    const sourcePath = result.filePaths[0]
    if (result.canceled || !sourcePath) {
      return null
    }
    const imported = await importCustomAppIcon(sourcePath)
    // Replacing the active custom icon leaves the setting unchanged, so no settings write re-applies it.
    if (imported.ok && store.getSettings().appIcon === CUSTOM_APP_ICON_ID) {
      await applyAppIconAsync(CUSTOM_APP_ICON_ID)
    }
    return imported
  })

  ipc.handle('appIcon:readCustomPreview', (): Promise<string | null> =>
    readCustomAppIconPreviewAsync()
  )

  ipc.handle('appIcon:removeCustom', async (): Promise<void> => {
    await removeCustomAppIcon()
  })
}
