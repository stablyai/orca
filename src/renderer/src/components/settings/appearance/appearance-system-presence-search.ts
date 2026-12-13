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
      'When enabled, closing the window keeps Orca running in the system tray instead of quitting. On Linux, if a system tray host cannot be confirmed, the window is minimized instead.'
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

const getMenuBarIconEntryCatalog = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate('settings.appearance.menuBarIcon.026624e2ec', 'Show menu bar icon'),
    description: translate(
      'settings.appearance.menuBarIcon.description',
      'Keep an Orca shortcut and activity indicator in the macOS menu bar.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.appearance.menuBarIcon.keyword.menuBar', 'menu bar', {
        englishOnly: true
      }),
      ...translateSearchKeyword('auto.components.settings.appearance.search.tray.tray', 'tray'),
      ...translateSearchKeyword('auto.components.settings.appearance.search.1f2880a9d5', 'orca'),
      ...translateSearchKeyword(
        'settings.appearance.menuBarIcon.keyword.statusItem',
        'status item',
        { englishOnly: true }
      ),
      ...translateSearchKeyword('settings.appearance.menuBarIcon.keyword.activity', 'activity', {
        englishOnly: true
      }),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.tray.background',
        'background'
      )
    ]
  }
])

type SystemPresenceSearchOptions = {
  showMenuBarIcon?: boolean
  showSystemTray?: boolean
}

export function getSystemTrayEntries(
  options: SystemPresenceSearchOptions = {}
): SettingsSearchEntry[] {
  const show =
    options.showSystemTray ??
    // Web clients have no local tray.
    (['win32', 'linux'].includes(getRendererAppPlatform()) && !isWebClientLocation())
  return show ? getSystemTrayEntryCatalog() : []
}

export function getMenuBarIconEntries(
  options: SystemPresenceSearchOptions = {}
): SettingsSearchEntry[] {
  const show =
    options.showMenuBarIcon ?? (getRendererAppPlatform() === 'darwin' && !isWebClientLocation())
  return show ? getMenuBarIconEntryCatalog() : []
}

export function getNotchAgentStatusEntries(): SettingsSearchEntry[] {
  if (getRendererAppPlatform() !== 'darwin' || isWebClientLocation()) {
    return []
  }
  return [
    {
      title: translate('settings.appearance.notch.title', 'Show agent status at the notch'),
      description: translate(
        'settings.appearance.notch.description',
        'See running agents and sessions that need attention without opening Orca.'
      ),
      keywords: [
        ...translateSearchKeyword('settings.appearance.notch.keyword.notch', 'notch', {
          englishOnly: true
        }),
        ...translateSearchKeyword('settings.appearance.notch.keyword.agents', 'agents'),
        ...translateSearchKeyword('settings.appearance.notch.keyword.status', 'status'),
        ...translateSearchKeyword('settings.appearance.notch.keyword.island', 'dynamic island', {
          englishOnly: true
        })
      ]
    }
  ]
}
