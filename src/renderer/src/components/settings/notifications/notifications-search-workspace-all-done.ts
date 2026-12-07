import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const getWorkspaceAllDoneSearchCatalog = createLocalizedCatalog(() => [
  {
    title: translate(
      'settings.notifications.notifyOnlyWhenWorkspaceAgentsDone.label',
      'Wait until all workspace agents finish'
    ),
    description: translate(
      'settings.notifications.notifyOnlyWhenWorkspaceAgentsDone.description',
      'Only notify when every agent and child task in the workspace finishes. Permission and input prompts still notify right away.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.notifications.search.ca8faa40d7',
        'notifications'
      ),
      ...translateSearchKeyword(
        'settings.notifications.notifyOnlyWhenWorkspaceAgentsDone.search.workspace',
        'workspace'
      ),
      ...translateSearchKeyword(
        'settings.notifications.notifyOnlyWhenWorkspaceAgentsDone.search.all',
        'all'
      ),
      ...translateSearchKeyword(
        'settings.notifications.notifyOnlyWhenWorkspaceAgentsDone.search.batch',
        'batch'
      )
    ]
  }
])
