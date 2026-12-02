import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const getOfficeSettingsSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('office.settings.showSection', 'Show Office section'),
    description: translate(
      'office.settings.showSectionDescription',
      'Show your offices in the sidebar and in Cmd+J. Hiding them keeps every office and its chat.'
    ),
    keywords: [
      ...translateSearchKeyword('office.settings.keywordOffice', 'office'),
      ...translateSearchKeyword('office.settings.keywordAgents', 'agents'),
      ...translateSearchKeyword('office.settings.keywordDelegate', 'delegate'),
      ...translateSearchKeyword('office.settings.keywordSidebar', 'sidebar')
    ]
  }
])
