import type { SettingsSearchEntry } from '../search/settings-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'

export const getThemeEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate('auto.components.settings.appearance.search.71e06350b4', 'Theme'),
    description: translate(
      'auto.components.settings.appearance.search.0709c794f7',
      'Choose how Orca looks in the app window.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.appearance.search.262fe1d24f', 'dark'],
      ['auto.components.settings.appearance.search.44d873fd18', 'light'],
      ['auto.components.settings.appearance.search.3a9b69d734', 'system'],
      ['auto.components.settings.appearance.search.matchTerminal', 'match terminal']
    ])
  }
])

export const getThemeSlotSearchEntries = createLocalizedCatalog(
  (): Record<'light' | 'dark', SettingsSearchEntry> => {
    const shared = searchKeywords([
      ['auto.components.settings.claudeSubagentNavigation.search.plugin', 'plugin'],
      ['auto.components.settings.terminal.search.0ce176909a', 'theme'],
      ['auto.components.settings.appearance.search.96b4fb0064', 'terminal'],
      ['auto.components.settings.appearance.search.matchTerminal', 'match terminal']
    ])
    const description = translate(
      'auto.components.settings.AppearanceInterfaceSection.themeSlot.description',
      'App colors for this mode.'
    )
    return {
      light: {
        title: translate(
          'auto.components.settings.AppearanceInterfaceSection.lightTheme',
          'Light theme'
        ),
        description,
        keywords: searchKeywords([
          ...shared,
          ['auto.components.settings.appearance.search.44d873fd18', 'light']
        ])
      },
      dark: {
        title: translate(
          'auto.components.settings.AppearanceInterfaceSection.darkTheme',
          'Dark theme'
        ),
        description,
        keywords: searchKeywords([
          ...shared,
          ['auto.components.settings.appearance.search.262fe1d24f', 'dark']
        ])
      }
    }
  }
)

export const getMotionPresetSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('auto.components.settings.PluginMotionPresetSetting.title', 'Button motion'),
  description: translate(
    'auto.components.settings.PluginMotionPresetSetting.description',
    'Motion presets come from enabled plugins. If a plugin is disabled, removed, or its preset fails validation, Orca falls back to its default look.'
  ),
  keywords: searchKeywords([
    ['auto.components.settings.claudeSubagentNavigation.search.plugin', 'plugin'],
    ['settings.appearance.editorTheme.keyword.motion', 'motion'],
    ['settings.appearance.editorTheme.keyword.animation', 'animation'],
    ['settings.appearance.editorTheme.keyword.transition', 'transition'],
    ['settings.appearance.editorTheme.keyword.indicator', 'indicator']
  ])
}))

export const getPluginIconThemeSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate(
    'auto.components.settings.AppearanceInterfaceSection.pluginIconTheme.title',
    'Icon theme'
  ),
  description: translate(
    'auto.components.settings.AppearanceInterfaceSection.pluginIconTheme.description',
    'File and folder icons from an enabled plugin.'
  ),
  keywords: searchKeywords([
    ['auto.components.settings.claudeSubagentNavigation.search.plugin', 'plugin'],
    ['auto.components.settings.RepositoryIconPicker.b2d7fd2116', 'Icon'],
    ['auto.components.settings.browser.search.8dd4805991', 'file'],
    ['auto.components.settings.general.search.7887a2c262', 'folder']
  ])
}))
