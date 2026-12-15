import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'

const getDisplayedConversationCompletionCatalog = createLocalizedCatalog(() => [
  {
    title: translate(
      'settings.notifications.displayedConversationCompletion.label',
      'Notify when the displayed conversation finishes'
    ),
    description: translate(
      'settings.notifications.displayedConversationCompletion.description',
      'Having a chat on screen no longer silences its finished alert and sound. Suppress while focused still applies; marking the chat read cancels a pending alert. Off by default.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.notifications.search.ca8faa40d7',
        'notifications'
      ),
      ...translateSearchKeyword(
        'settings.notifications.displayedConversationCompletion.search.chat',
        'chat'
      ),
      ...translateSearchKeyword(
        'settings.notifications.displayedConversationCompletion.search.sound',
        'sound'
      ),
      ...translateSearchKeyword(
        'settings.notifications.displayedConversationCompletion.search.background',
        'background'
      )
    ]
  }
])

const getDockBadgeCatalog = createLocalizedCatalog(() => [
  {
    title: translate('settings.notifications.dockUnreadBadge.label', 'Unread count on Dock icon'),
    description: translate(
      'settings.notifications.dockUnreadBadge.description',
      'Show how many workspaces have unread activity on the Dock icon. Off by default.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.notifications.dockUnreadBadge.search.dock', 'dock'),
      ...translateSearchKeyword('settings.notifications.dockUnreadBadge.search.badge', 'badge'),
      ...translateSearchKeyword('settings.notifications.dockUnreadBadge.search.unread', 'unread')
    ]
  }
])

/** Rows only the desktop app shows; browser clients deliver no notifications. */
export function getDesktopNotificationSearchEntries(): ReturnType<
  typeof getDisplayedConversationCompletionCatalog
> {
  // Only the macOS desktop app shows the Dock row.
  return getRendererAppPlatform() === 'darwin'
    ? [...getDisplayedConversationCompletionCatalog(), ...getDockBadgeCatalog()]
    : getDisplayedConversationCompletionCatalog()
}
