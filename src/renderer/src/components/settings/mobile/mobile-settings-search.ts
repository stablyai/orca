import type { SettingsSearchEntry } from '../search/settings-search'
import { getMobilePaneSearchEntries } from './mobile-pane-search'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getMobileViewsSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('settings.mobile.viewsBanner.title', 'Threads are coming to mobile soon'),
  description: translate(
    'settings.mobile.viewsBanner.body',
    'Workspaces and Bots work on mobile today. Threads arrives in the next app update.'
  )
}))

export const getMobileOverviewSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('auto.components.settings.mobile.settings.search.ffd52a96e4', 'Mobile'),
  description: translate(
    'auto.components.settings.mobile.settings.search.671eb4173c',
    'Control terminals and agents from your phone.'
  ),
  keywords: searchKeywords([
    ['auto.components.settings.mobile.settings.search.f213400800', 'mobile'],
    ['auto.components.settings.mobile.settings.search.f4ed142753', 'phone'],
    ['auto.components.settings.mobile.settings.search.5d5af8e041', 'iphone'],
    ['auto.components.settings.mobile.settings.search.cf2c93b479', 'pair'],
    ['auto.components.settings.mobile.settings.search.87816d1c59', 'qr'],
    ['auto.components.settings.mobile.settings.search.59b1d75fd1', 'code'],
    ['auto.components.settings.mobile.settings.search.0b7e585cb9', 'scan'],
    ['auto.components.settings.mobile.settings.search.7e801801ac', 'remote'],
    ['auto.components.settings.mobile.settings.search.e4f4daea0e', 'relay'],
    [
      'auto.components.settings.mobile.settings.search.a7eececc1d',
      'android',
      { aliases: ['google play', 'play store', 'orca ide'] }
    ],
    ['auto.components.settings.mobile.settings.search.6bfa001752', 'apk'],
    ['auto.components.settings.mobile.settings.search.8d4ba0ef09', 'beta'],
    ['auto.components.settings.mobile.settings.search.b730ff7049', 'app']
  ])
}))

export const getMobileSidebarShortcutSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate(
      'auto.components.settings.mobile.settings.search.b305668a18',
      'Show Orca Mobile button'
    ),
    description: translate(
      'auto.components.settings.mobile.settings.search.682293cadf',
      'Show the Orca Mobile button at the top of the left sidebar.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.mobile.settings.search.74618577c7', 'mobile'],
      ['auto.components.settings.mobile.settings.search.5e5b8878bf', 'phone'],
      ['auto.components.settings.mobile.settings.search.5bff6a2ef0', 'sidebar'],
      ['auto.components.settings.mobile.settings.search.6cf5f54ce1', 'button'],
      ['auto.components.settings.mobile.settings.search.648eeada79', 'hide'],
      ['auto.components.settings.mobile.settings.search.ac79fe4a04', 'show']
    ])
  })
)

export const getMobileSettingsPaneSearchEntries = createLocalizedCatalog(
  (): SettingsSearchEntry[] => [
    getMobileViewsSearchEntry(),
    getMobileOverviewSearchEntry(),
    getMobileSidebarShortcutSearchEntry(),
    ...getMobilePaneSearchEntries()
  ]
)
