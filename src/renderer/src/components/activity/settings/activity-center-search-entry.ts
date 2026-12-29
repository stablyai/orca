import type { SettingsSearchEntry } from '../../settings/search/settings-search'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../../settings/search/settings-search-keywords'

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
    keywords: searchKeywords([
      ['auto.components.settings.experimental.search.0d24759f14', 'experimental'],
      ['auto.components.settings.experimental.search.activityCenter.activity', 'activity'],
      [
        'auto.components.settings.experimental.search.activityCenter.activityCenter',
        'activity center'
      ],
      ['auto.components.settings.experimental.search.activityCenter.inbox', 'inbox'],
      [
        'auto.components.settings.experimental.search.activityCenter.notifications',
        'notifications'
      ],
      ['auto.components.settings.experimental.search.appRail.rail', 'rail'],
      ['auto.components.settings.experimental.search.activityCenter.agents', 'agents'],
      ['auto.components.settings.experimental.search.activityCenter.bots', 'bots']
    ])
  }
}
