import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { nativeChatAppshotSupported } from '#shared/native-chat/appshot/native-chat-appshot'

// The pane overview lands on its first card: macOS permissions, else the skill setup.
export const COMPUTER_USE_SETTINGS_TARGET_ID = 'computer-use-overview'
export const APPSHOT_SETTINGS_TARGET_ID = 'computer-use-appshot'

/** One gate for the Appshot row and its search entry. */
export function appshotSettingsAvailable(): boolean {
  const platform = globalThis.window?.api?.platform?.get()
  return Boolean(
    platform && nativeChatAppshotSupported(platform.platform, platform.osRelease ?? '')
  )
}

export const getAppshotSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: APPSHOT_SETTINGS_TARGET_ID,
    title: translate('settings.computerUse.appshot.label', 'Appshot'),
    description: translate(
      'settings.computerUse.appshot.searchDescription',
      'Attach the front window of another app to your last used chat with a shortcut.'
    ),
    keywords: searchKeywords([
      ['settings.computerUse.appshot.searchKeywordWindow', 'window screenshot'],
      ['settings.computerUse.appshot.searchKeywordShortcut', 'global shortcut'],
      ['settings.computerUse.appshot.searchKeywordChat', 'attach to chat']
    ])
  }
])

export const getComputerUsePaneSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: COMPUTER_USE_SETTINGS_TARGET_ID,
    title: translate('auto.components.settings.computer.use.search.c3c3d70b5e', 'Computer use'),
    description: translate(
      'auto.components.settings.computer.use.search.9210db582b',
      'Allow agents to inspect screenshots and operate local apps when you ask.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.computer.use.search.fefb452f5b', 'computer use'],
      ['auto.components.settings.computer.use.search.82f01c2d2c', 'accessibility'],
      ['auto.components.settings.computer.use.search.26c1290d83', 'screen recording'],
      ['auto.components.settings.computer.use.search.e27f8bafbf', 'screenshot'],
      ['auto.components.settings.computer.use.search.798be54d7e', 'automation'],
      ['auto.components.settings.computer.use.search.6e88da3508', 'skill']
    ])
  }
])
