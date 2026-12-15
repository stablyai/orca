import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword } from '../search/settings-search-keywords'

/** Search entry for the Notifications pane's "Notify about hidden workspaces" row. */
export const getHiddenWorkspacesSearchCatalog = createLocalizedCatalog(() => [
  {
    title: translate(
      'auto.components.settings.NotificationsPane.3b77513cd0',
      'Notify about hidden workspaces'
    ),
    description: translate(
      'auto.components.settings.NotificationsPane.e4b5e909ff',
      "When off, workspaces hidden by a Hide switch in the sidebar's Filters menu show no unread dot and send no notifications to this computer or your phone."
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.notifications.search.ca8faa40d7',
        'notifications'
      ),
      ...translateSearchKeyword('auto.components.settings.notifications.search.mute', 'mute')
    ]
  }
])
