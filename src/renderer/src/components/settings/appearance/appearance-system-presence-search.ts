import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { SettingsSearchEntry } from '../search/settings-search'
import { searchKeywords } from '../search/settings-search-keywords'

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
    keywords: searchKeywords([
      // Some locales word the visible label differently from this title.
      translate('auto.components.settings.AppearancePane.95a5581f66', 'Minimize to tray on close'),
      ['auto.components.settings.appearance.search.tray.tray', 'tray'],
      ['auto.components.settings.appearance.search.tray.system', 'system tray'],
      ['auto.components.settings.appearance.search.tray.minimize', 'minimize'],
      ['auto.components.settings.appearance.search.tray.close', 'close'],
      ['auto.components.settings.appearance.search.e5bc35d59e', 'window'],
      ['auto.components.settings.appearance.search.tray.notification', 'notification area'],
      ['auto.components.settings.appearance.search.tray.background', 'background']
    ])
  }
])

const getMenuBarIconEntryCatalog = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate('settings.appearance.menuBarIcon.026624e2ec', 'Show menu bar icon'),
    description: translate(
      'settings.appearance.menuBarIcon.description',
      'Access Orca and check activity from the macOS menu bar.'
    ),
    keywords: searchKeywords([
      ['settings.appearance.menuBarIcon.keyword.menuBar', 'menu bar', { englishOnly: true }],
      ['auto.components.settings.appearance.search.tray.tray', 'tray'],
      ['auto.components.settings.appearance.search.1f2880a9d5', 'orca'],
      ['settings.appearance.menuBarIcon.keyword.statusItem', 'status item', { englishOnly: true }],
      ['settings.appearance.menuBarIcon.keyword.activity', 'activity', { englishOnly: true }],
      ['auto.components.settings.appearance.search.tray.background', 'background']
    ])
  }
])

const getNotchFullScreenEntryCatalog = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate(
      'settings.appearance.notchFullScreen.title',
      'Use the area around the notch in full screen'
    ),
    description: translate(
      'settings.appearance.notchFullScreen.description',
      'Use non-native full screen on macOS so Orca fills the space beside the camera housing. Leaves Orca in the current Space and keeps tabs clear of the notch.'
    ),
    keywords: searchKeywords([
      ['settings.appearance.notchFullScreen.keyword.notch', 'notch', { englishOnly: true }],
      [
        'settings.appearance.notchFullScreen.keyword.fullScreen',
        'full screen',
        { englishOnly: true }
      ],
      [
        'settings.appearance.notchFullScreen.keyword.fullscreen',
        'fullscreen',
        { englishOnly: true }
      ],
      ['settings.appearance.notchFullScreen.keyword.macos', 'macos', { englishOnly: true }]
    ])
  }
])

type SystemPresenceSearchOptions = {
  showMenuBarIcon?: boolean
  showNotchFullScreen?: boolean
}

export function getSystemTrayEntries(): SettingsSearchEntry[] {
  // Web clients have no local tray.
  const show = ['win32', 'linux'].includes(getRendererAppPlatform()) && !isWebClientLocation()
  return show ? getSystemTrayEntryCatalog() : []
}

export function getMenuBarIconEntries(
  options: SystemPresenceSearchOptions = {}
): SettingsSearchEntry[] {
  const show =
    options.showMenuBarIcon ?? (getRendererAppPlatform() === 'darwin' && !isWebClientLocation())
  return show ? getMenuBarIconEntryCatalog() : []
}

export function getNotchFullScreenEntries(
  options: SystemPresenceSearchOptions = {}
): SettingsSearchEntry[] {
  const show =
    options.showNotchFullScreen ?? (getRendererAppPlatform() === 'darwin' && !isWebClientLocation())
  return show ? getNotchFullScreenEntryCatalog() : []
}
