import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'

const getGeneralStartupSearchCatalog = createLocalizedCatalog(() => ({
  launchAtLogin: {
    id: GENERAL_SETTING_ANCHORS.launchAtLogin,
    targetSectionId: GENERAL_SETTING_ANCHORS.launchAtLogin,
    title: translate('settings.general.startup.launchAtLogin.title', 'Launch Orca at login'),
    description: translate(
      'settings.general.startup.launchAtLogin.description',
      'Automatically open Orca when you sign in to your computer.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.general.search.keywords.startup', 'startup'),
      ...translateSearchKeyword('settings.general.search.keywords.login', 'login'),
      ...translateSearchKeyword('settings.general.search.keywords.boot', 'boot'),
      ...translateSearchKeyword('settings.general.search.keywords.autostart', 'autostart')
    ]
  },
  startMinimized: {
    id: GENERAL_SETTING_ANCHORS.startMinimizedAtLogin,
    targetSectionId: GENERAL_SETTING_ANCHORS.startMinimizedAtLogin,
    title: translate('settings.general.startup.startMinimized.title', 'Start minimized at login'),
    description: translate(
      'settings.general.startup.startMinimized.description',
      'Start Orca hidden or minimized when it launches at login.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.general.search.keywords.startup', 'startup'),
      ...translateSearchKeyword('settings.general.search.keywords.login', 'login'),
      ...translateSearchKeyword('settings.general.search.keywords.boot', 'boot'),
      ...translateSearchKeyword('settings.general.search.keywords.autostart', 'autostart'),
      ...translateSearchKeyword('settings.general.search.keywords.minimized', 'minimized')
    ]
  },
  minimizedDescriptions: {
    win32: translate(
      'settings.general.startup.startMinimized.descriptionWindows',
      'Keep the main window hidden in the system tray when Orca launches at login.'
    ),
    darwin: translate(
      'settings.general.startup.startMinimized.descriptionMac',
      'Keep the main window hidden in the menu bar and Dock when Orca launches at login.'
    ),
    linux: translate(
      'settings.general.startup.startMinimized.descriptionLinux',
      'Start Orca minimized to the taskbar when it launches at login.'
    )
  }
}))

export function getGeneralStartupSearchEntries(
  platform: NodeJS.Platform = window.api.platform.get().platform
) {
  const catalog = getGeneralStartupSearchCatalog()
  const description =
    platform === 'win32'
      ? catalog.minimizedDescriptions.win32
      : platform === 'darwin'
        ? catalog.minimizedDescriptions.darwin
        : catalog.minimizedDescriptions.linux
  return {
    launchAtLogin: catalog.launchAtLogin,
    startMinimized: { ...catalog.startMinimized, description }
  }
}
