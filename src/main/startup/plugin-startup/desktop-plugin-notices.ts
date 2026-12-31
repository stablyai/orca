import { broadcastToAllWindows } from '../../host/full-window-broadcast-port'
import type { PluginService } from '../../plugins/plugin-service'
import type { Store } from '../../persistence/loading-store/store'
import { setMainPluginLanguagePacks, setMainUiLanguage } from '../../i18n/main-i18n'
import { isUsablePluginLanguagePack } from '#shared/plugins/languages/plugin-language-pack-usability'
import { rebuildAppMenu } from '../../menu/register-app-menu'
import { rebuildSystemTrayMenu } from '../../tray/system-tray'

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
    broadcastToAllWindows('plugins:changed', event)
  })
}
