import type { SettingsSearchEntry } from '../../settings/search/settings-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../../settings/search/settings-search-keywords'

export function getActivityCenterSearchEntry(): SettingsSearchEntry {
  return {
    title: translate(
      'auto.components.settings.experimental.search.activityCenter.title',
      'Activity Center'
    ),
    description: translate(
      'auto.components.settings.experimental.search.activityCenter.description',
      'Unified inbox on the app rail for agents and bots that need your attention.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.experimental.search.0d24759f14',
        'experimental'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.experimental.search.activityCenter.activity',
        'activity'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.experimental.search.activityCenter.activityCenter',
        'activity center'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.experimental.search.activityCenter.inbox',
        'inbox'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.experimental.search.activityCenter.notifications',
        'notifications'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.experimental.search.appRail.rail',
        'rail'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.experimental.search.activityCenter.agents',
        'agents'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.experimental.search.activityCenter.bots',
        'bots'
      )
    ]
  }
}
