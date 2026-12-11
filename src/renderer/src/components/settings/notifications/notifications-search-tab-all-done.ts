import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const getTabAllDoneSearchCatalog = createLocalizedCatalog(() => [
  {
    title: translate(
      'settings.notifications.notifyOnlyWhenTabAgentsDone.label',
      'Wait until all agents in a tab finish'
    ),
    description: translate(
      'settings.notifications.notifyOnlyWhenTabAgentsDone.description',
      'Only notify when every agent and child task in the tab finishes. Permission and input prompts still notify right away.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.notifications.search.ca8faa40d7',
        'notifications'
      ),
      ...translateSearchKeyword(
        'settings.notifications.notifyOnlyWhenTabAgentsDone.search.tab',
        'tab'
      ),
      ...translateSearchKeyword(
        'settings.notifications.notifyOnlyWhenTabAgentsDone.search.all',
        'all'
      ),
      ...translateSearchKeyword(
        'settings.notifications.notifyOnlyWhenTabAgentsDone.search.batch',
        'batch'
      )
    ]
  }
])
