import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import {
  isTaskIntegrationVisible,
  type TaskIntegrationVisibility
} from '../../../../../shared/work-items/task-providers'

export const getTasksPaneSearchKeywords = (settings?: TaskIntegrationVisibility | null) => [
  ...searchKeywords([
    ['auto.components.settings.tasks.search.2ec54bee51', 'tasks'],
    ['auto.components.settings.tasks.search.cf0e3e0c2f', 'provider'],
    ['auto.components.settings.tasks.search.3d81c26d78', 'source'],
    ['auto.components.settings.tasks.search.c10ac2125e', 'github'],
    ['auto.components.settings.tasks.search.11f001cdd4', 'gitlab'],
    ['auto.components.settings.tasks.search.44083ae418', 'display'],
    ['auto.components.settings.tasks.search.58cda6f9c0', 'hide'],
    ['auto.components.settings.tasks.search.setup', 'setup'],
    ['auto.components.settings.tasks.search.apiKey', 'api key'],
    ['auto.components.settings.tasks.search.skill', 'skill'],
    ['auto.components.settings.tasks.search.connect', 'connect']
  ]),
  ...(isTaskIntegrationVisible(settings, 'linear')
    ? searchKeywords([['auto.components.settings.tasks.search.412ec3c702', 'linear']])
    : []),
  ...(isTaskIntegrationVisible(settings, 'jira')
    ? searchKeywords([
        ['auto.components.settings.tasks.search.5430396e11', 'jira'],
        ['auto.components.settings.tasks.search.604d8e4089', 'atlassian']
      ])
    : [])
]

export const getTasksPaneSearchEntries = (settings?: TaskIntegrationVisibility | null) => [
  {
    title: translate('auto.components.settings.tasks.search.12d2fdff3c', 'Task providers'),
    description: translate(
      'settings.tasks.providersDescription',
      'Choose which issue trackers appear in Tasks.'
    ),
    keywords: getTasksPaneSearchKeywords(settings)
  }
]
