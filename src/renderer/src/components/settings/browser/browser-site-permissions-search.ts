import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getBrowserSitePermissionsSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate('settings.browser.sitePermissions.title', 'Site permissions'),
    description: translate(
      'settings.browser.sitePermissions.description',
      'Review site permissions for your camera, microphone, location, external apps and more.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.browser.search.2d2d995c58', 'browser'],
      ['settings.browser.sitePermissions.search.permissions', 'permissions'],
      ['settings.browser.sitePermissions.search.camera', 'camera'],
      ['settings.browser.sitePermissions.search.microphone', 'microphone'],
      ['settings.browser.sitePermissions.search.location', 'location'],
      ['settings.browser.sitePermissions.search.notifications', 'notifications'],
      ['settings.browser.sitePermissions.search.clipboard', 'clipboard'],
      ['settings.browser.sitePermissions.search.localNetwork', 'local network'],
      ['settings.browser.sitePermissions.search.apps', 'apps']
    ])
  })
)
