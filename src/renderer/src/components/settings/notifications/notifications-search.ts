import { translate } from '@/i18n/i18n'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { SettingsSearchEntry } from '../search/settings-search'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import {
  getLocalNotificationsPaneSearchEntries,
  getWebLocalNotificationsPaneSearchEntries
} from './local-notifications-search'

/** Web clients always use browser-local NotificationsPane; desktop remote hosts use ServerNotificationsPane. */
export function isLocalNotificationsPaneVisible(args: {
  isWebClient: boolean
  pickedHost?: RuntimeClientTarget
  defaultHost: RuntimeClientTarget
}): boolean {
  if (args.isWebClient) {
    return true
  }
  return (args.pickedHost ?? args.defaultHost).kind === 'local'
}

function createHostNotificationsEntries(isWebClient: boolean): SettingsSearchEntry[] {
  return [
    {
      title: translate(
        'auto.components.settings.notifications.search.25f58f061f',
        'Enable notifications'
      ),
      description: isWebClient
        ? translate(
            'auto.components.settings.notifications.search.webMasterDescription',
            'Master switch for Orca browser notifications.'
          )
        : translate(
            'auto.components.settings.notifications.search.0534c76311',
            'Master switch for Orca desktop notifications.'
          ),
      keywords: isWebClient
        ? [
            ...translateSearchKeyword(
              'auto.components.settings.notifications.search.ca8faa40d7',
              'notifications'
            ),
            ...translateSearchKeyword(
              'auto.components.settings.notifications.search.webBrowser',
              'browser'
            )
          ]
        : [
            ...translateSearchKeyword(
              'auto.components.settings.notifications.search.ca8faa40d7',
              'notifications'
            ),
            ...translateSearchKeyword(
              'auto.components.settings.notifications.search.51ae2183e1',
              'desktop'
            ),
            ...translateSearchKeyword(
              'auto.components.settings.notifications.search.72539aede4',
              'system'
            ),
            ...translateSearchKeyword(
              'auto.components.settings.notifications.search.adbc3a0fcf',
              'native'
            )
          ]
    },
    {
      title: translate(
        'auto.components.settings.notifications.search.db32fed5aa',
        'Agent task complete'
      ),
      description: translate(
        'auto.components.settings.notifications.search.10d83ef8dc',
        'Notify when a coding agent transitions from working to idle.'
      ),
      keywords: [
        ...translateSearchKeyword(
          'auto.components.settings.notifications.search.ca8faa40d7',
          'notifications'
        ),
        ...translateSearchKeyword(
          'auto.components.settings.notifications.search.7fa07e9600',
          'agent'
        ),
        ...translateSearchKeyword(
          'auto.components.settings.notifications.search.5f7472d3fb',
          'complete'
        ),
        ...translateSearchKeyword(
          'auto.components.settings.notifications.search.dd9d3e5f0f',
          'idle'
        ),
        ...translateSearchKeyword(
          'auto.components.settings.notifications.search.193e1f107c',
          'task'
        )
      ]
    },
    {
      title: translate(
        'auto.components.settings.notifications.search.32f70cca40',
        'Agent needs input'
      ),
      description: translate(
        'auto.components.settings.notifications.search.c9b2b656e0',
        'Notify when a coding agent asks for permission or has a question.'
      ),
      keywords: [
        ...translateSearchKeyword(
          'auto.components.settings.notifications.search.ca8faa40d7',
          'notifications'
        ),
        ...translateSearchKeyword(
          'auto.components.settings.notifications.search.7fa07e9600',
          'agent'
        ),
        ...translateSearchKeyword(
          'auto.components.settings.notifications.search.b8bf5471d1',
          'permission'
        ),
        ...translateSearchKeyword(
          'auto.components.settings.notifications.search.5b9dafd570',
          'question'
        ),
        ...translateSearchKeyword(
          'auto.components.settings.notifications.search.009548060d',
          'input'
        )
      ]
    },
    {
      title: translate('auto.components.settings.notifications.search.209323590a', 'Terminal bell'),
      description: translate(
        'auto.components.settings.notifications.search.d3f1c48677',
        'Notify when a background terminal emits a bell character.'
      ),
      keywords: [
        ...translateSearchKeyword(
          'auto.components.settings.notifications.search.ca8faa40d7',
          'notifications'
        ),
        ...translateSearchKeyword(
          'auto.components.settings.notifications.search.c638ae989d',
          'terminal'
        ),
        ...translateSearchKeyword(
          'auto.components.settings.notifications.search.ae0487f8fd',
          'bell'
        ),
        ...translateSearchKeyword(
          'auto.components.settings.notifications.search.a2ab73b325',
          'attention'
        )
      ]
    }
  ]
}

const getHostNotificationsCatalog = createLocalizedCatalog(() =>
  createHostNotificationsEntries(false)
)
const getWebHostNotificationsCatalog = createLocalizedCatalog(() =>
  createHostNotificationsEntries(true)
)

export type NotificationsPaneSearchOptions = {
  includeLocalNotifications: boolean
  isWebClient?: boolean
}

export function getNotificationsPaneSearchEntries({
  includeLocalNotifications,
  isWebClient = false
}: NotificationsPaneSearchOptions): SettingsSearchEntry[] {
  if (isWebClient) {
    return [...getWebHostNotificationsCatalog(), ...getWebLocalNotificationsPaneSearchEntries()]
  }
  return includeLocalNotifications
    ? [...getHostNotificationsCatalog(), ...getLocalNotificationsPaneSearchEntries()]
    : getHostNotificationsCatalog()
}
