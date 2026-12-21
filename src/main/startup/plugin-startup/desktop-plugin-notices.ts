import { BrowserWindow } from 'electron'
import type { PluginService } from '../../plugins/plugin-service'
import type { Store } from '../../persistence/loading-store/store'
import { setMainPluginLanguagePacks, setMainUiLanguage } from '../../i18n/main-i18n'
import { isUsablePluginLanguagePack } from '../../../shared/plugins/languages/plugin-language-pack-usability'
import { rebuildAppMenu } from '../../menu/register-app-menu'
import { rebuildSystemTrayMenu } from '../../tray/system-tray'
import { getPluginsDataDir } from '../../plugins/discovery/plugin-discovery'
import { watchPluginDataFiles } from '../../plugins/storage/plugin-data-file-watcher'
import { PLUGIN_SETTINGS_CHANGED_CHANNEL } from '../../../shared/plugins/events/plugin-change-event'

export function bindDesktopPluginNotices(pluginService: PluginService, store: Store): void {
  pluginService.onChanged((event) => {
    if (
      event.contentPacksChanged &&
      setMainPluginLanguagePacks(
        pluginService.contentPacks.languagePacks.list().filter(isUsablePluginLanguagePack)
      )
    ) {
      void setMainUiLanguage(store.getSettings().uiLanguage).then(() => {
        rebuildAppMenu()
        rebuildSystemTrayMenu()
      })
    }
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send('plugins:changed', event)
      }
    }
  })
}

/** Edits to plugin settings/storage files, from Quibo or outside it, reach panels, workers and Settings. */
export function watchDesktopPluginDataFiles(pluginService: PluginService): () => void {
  return watchPluginDataFiles(getPluginsDataDir(pluginService.options.userDataPath), (change) => {
    for (const key of change.keys) {
      pluginService.panelBridge.dataChanged(change.pluginKey, change.area, key)
    }
    if (change.area !== 'settings') {
      return
    }
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(PLUGIN_SETTINGS_CHANGED_CHANNEL, { pluginKey: change.pluginKey })
      }
    }
  })
}
