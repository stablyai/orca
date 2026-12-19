import type { SettingsSearchEntry } from '../search/settings-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const getThemeEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate('auto.components.settings.appearance.search.71e06350b4', 'Theme'),
    description: translate(
      'auto.components.settings.appearance.search.0709c794f7',
      'Choose how Quibo looks in the app window.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.appearance.search.262fe1d24f', 'dark'),
      ...translateSearchKeyword('auto.components.settings.appearance.search.44d873fd18', 'light'),
      ...translateSearchKeyword('auto.components.settings.appearance.search.3a9b69d734', 'system'),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.matchTerminal',
        'match terminal'
      )
    ]
  }
])

export const getThemeSlotSearchEntries = createLocalizedCatalog(
  (): Record<'light' | 'dark', SettingsSearchEntry> => {
    const shared = [
      ...translateSearchKeyword(
        'auto.components.settings.claudeSubagentNavigation.search.plugin',
        'plugin'
      ),
      ...translateSearchKeyword('auto.components.settings.terminal.search.0ce176909a', 'theme'),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.96b4fb0064',
        'terminal'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.matchTerminal',
        'match terminal'
      )
    ]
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
        keywords: [
          ...shared,
          ...translateSearchKeyword(
            'auto.components.settings.appearance.search.44d873fd18',
            'light'
          )
        ]
      },
      dark: {
        title: translate(
          'auto.components.settings.AppearanceInterfaceSection.darkTheme',
          'Dark theme'
        ),
        description,
        keywords: [
          ...shared,
          ...translateSearchKeyword('auto.components.settings.appearance.search.262fe1d24f', 'dark')
        ]
      }
    }
  }
)

export const getPluginIconThemeSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate(
    'auto.components.settings.AppearanceInterfaceSection.pluginIconTheme.title',
    'Icon theme'
  ),
  description: translate(
    'auto.components.settings.AppearanceInterfaceSection.pluginIconTheme.description',
    'File and folder icons from an enabled plugin.'
  ),
  keywords: [
    ...translateSearchKeyword(
      'auto.components.settings.claudeSubagentNavigation.search.plugin',
      'plugin'
    ),
    ...translateSearchKeyword('auto.components.settings.RepositoryIconPicker.b2d7fd2116', 'Icon'),
    ...translateSearchKeyword('auto.components.settings.browser.search.8dd4805991', 'file'),
    ...translateSearchKeyword('auto.components.settings.general.search.7887a2c262', 'folder')
  ]
}))
