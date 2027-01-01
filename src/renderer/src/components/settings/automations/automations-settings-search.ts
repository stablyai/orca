import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import { getMissedRunLimitSearchEntry } from './MissedRunLimitSetting'

export const getAutomationsSettingsSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.automations.d92f253d2d', 'Show Automations button'),
    description: translate(
      'auto.components.settings.automations.showButtonDescription',
      'Show the Automations shortcut in the sidebar.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.automations.keywordAutomations', 'automations'],
      ['auto.components.settings.automations.keywordSchedule', 'schedule'],
      ['auto.components.settings.automations.keywordAgent', 'agent'],
      ['auto.components.settings.automations.keywordRuns', 'runs']
    ])
  },
  getMissedRunLimitSearchEntry()
])
