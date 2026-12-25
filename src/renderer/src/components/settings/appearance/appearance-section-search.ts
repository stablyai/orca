import type { SettingsSearchEntry } from '../search/settings-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'

export const getAppearanceSectionEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate('auto.components.settings.AppearancePane.interfaceTitle', 'Interface')
  },
  {
    title: translate('auto.components.settings.AppearancePane.terminalTitle', 'Terminal')
  },
  {
    title: translate('auto.components.settings.AppearancePane.e90c5d745a', 'Window & sidebar'),
    description: translate(
      'auto.components.settings.AppearancePane.windowSidebarSummary',
      'Sidebar, status bar, and file explorer'
    )
  }
])
