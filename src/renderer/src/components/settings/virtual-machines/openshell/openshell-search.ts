import type { SettingsSearchEntry } from '../../search/settings-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getOpenShellSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('auto.components.settings.openShell.search.title', 'NVIDIA OpenShell'),
  description: translate(
    'auto.components.settings.openShell.search.description',
    'Run each workspace in its own policy-enforced OpenShell sandbox.'
  ),
  keywords: [
    ...translateSearchKeyword(
      'auto.components.settings.experimental.search.0d24759f14',
      'experimental'
    ),
    ...translateSearchKeyword('auto.components.settings.openShell.search.keywordNvidia', 'nvidia'),
    ...translateSearchKeyword(
      'auto.components.settings.ephemeralVms.search.keywordSandbox',
      'sandbox'
    ),
    ...translateSearchKeyword('auto.components.settings.openShell.search.keywordPolicy', 'policy')
  ],
  targetSectionId: 'openshell'
}))
