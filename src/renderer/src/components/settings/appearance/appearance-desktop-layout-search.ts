import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import type { SettingsSearchEntry } from '../search/settings-search'

export const getDesktopLayoutOptions = createLocalizedCatalog(() => [
  {
    value: 'default' as const,
    label: translate(
      'auto.components.settings.AppearancePane.leftSidebarAppearance.default',
      'Default'
    )
  },
  {
    value: 'baseline-cards' as const,
    label: translate('auto.components.settings.appearance.search.desktopLayout.card', 'Card')
  }
])

export const getDesktopLayoutEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  targetSectionId: 'appearance-desktop-layout',
  title: translate('auto.components.settings.appearance.search.desktopLayout.title', 'Layout'),
  description: translate(
    'auto.components.settings.appearance.search.desktopLayout.description',
    'Choose how the workspace sidebar, tabs and split panes are arranged.'
  ),
  keywords: getDesktopLayoutOptions().map((theme) => theme.label)
}))
