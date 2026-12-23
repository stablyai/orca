import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { SettingsSearchEntry } from '../search/settings-search'
import { translateSearchKeyword } from '../search/settings-search-keywords'

const getSystemTrayEntryCatalog = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate(
      'auto.components.settings.appearance.search.d408ece868',
      'Minimize to tray on close'
    ),
    description: translate(
      'auto.components.settings.appearance.search.4d5b9427b5',
      'Close the window to keep Orca running in the tray. On Linux without a detected tray, Orca minimizes.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.appearance.search.tray.tray', 'tray'),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.tray.system',
        'system tray'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.tray.minimize',
        'minimize'
      ),
      ...translateSearchKeyword('auto.components.settings.appearance.search.tray.close', 'close'),
      ...translateSearchKeyword('auto.components.settings.appearance.search.e5bc35d59e', 'window'),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.tray.notification',
        'notification area'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.tray.background',
        'background'
      )
    ]
  }
])

type SystemTraySearchOptions = {
  showSystemTray?: boolean
}

export function getSystemTrayEntries(options: SystemTraySearchOptions = {}): SettingsSearchEntry[] {
  const show =
    options.showSystemTray ??
    // Web clients have no local tray.
    (['win32', 'linux'].includes(getRendererAppPlatform()) && !isWebClientLocation())
  return show ? getSystemTrayEntryCatalog() : []
}
