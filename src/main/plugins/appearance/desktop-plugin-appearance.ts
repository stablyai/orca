import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { Store } from '../../persistence/loading-store/store'
import type { PluginService } from '../plugin-service'
import { createPluginAppearanceService } from './plugin-appearance-service'

export function createDesktopPluginAppearance(
  store: Store,
  plugins: () => PluginService | null,
  userDataPath: string,
  setThemeSource: (theme: GlobalSettings['theme']) => void,
  registerCleanup: (cleanup: () => void) => void
) {
  // Why here: desktop settings writes must also retarget Electron's native theme source.
  const appearance = createPluginAppearanceService(
    {
      getSettings: () => store.getSettings(),
      updateSettings: (updates) => {
        const settings = store.updateSettings(updates, { notifyListeners: true })
        setThemeSource(settings.theme)
      }
    },
    userDataPath,
    plugins
  )
  const unsubscribe = store.onSettingsChanged((updates) => appearance.settingsChanged(updates))
  registerCleanup(unsubscribe)
  return appearance
}
