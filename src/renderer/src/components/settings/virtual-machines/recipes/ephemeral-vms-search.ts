import type { SettingsSearchEntry } from '../../search/settings-search'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getEphemeralVmsSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('auto.components.settings.ephemeralVms.search.cloudVmTitle', 'Cloud VM'),
  description: translate(
    'auto.components.settings.ephemeralVms.search.description',
    'Learn how repo-owned recipes give each workspace its own on-demand, disposable environment.'
  ),
  keywords: searchKeywords([
    ['auto.components.settings.experimental.search.0d24759f14', 'experimental'],
    ['auto.components.settings.ephemeralVms.search.keywordVm', 'vm'],
    ['auto.components.settings.ephemeralVms.search.keywordSandbox', 'sandbox'],
    ['auto.components.settings.ephemeralVms.search.keywordCloud', 'cloud'],
    ['auto.components.settings.ephemeralVms.search.keywordRecipe', 'recipe'],
    ['auto.components.settings.ephemeralVms.search.keywordEphemeral', 'ephemeral']
  ]),
  targetSectionId: 'ephemeral-vms'
}))
