import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getTasksPaneSearchKeywords = createLocalizedCatalog(() =>
  searchKeywords([
    ['auto.components.settings.tasks.search.2ec54bee51', 'tasks'],
    ['auto.components.settings.tasks.search.cf0e3e0c2f', 'provider'],
    ['auto.components.settings.tasks.search.3d81c26d78', 'source'],
    ['auto.components.settings.tasks.search.c10ac2125e', 'github'],
    ['auto.components.settings.tasks.search.11f001cdd4', 'gitlab'],
    ['auto.components.settings.tasks.search.412ec3c702', 'linear'],
    ['auto.components.settings.tasks.search.5430396e11', 'jira'],
    ['auto.components.settings.tasks.search.604d8e4089', 'atlassian'],
    ['auto.components.settings.tasks.search.44083ae418', 'display'],
    ['auto.components.settings.tasks.search.58cda6f9c0', 'hide'],
    ['auto.components.settings.tasks.search.setup', 'setup'],
    ['auto.components.settings.tasks.search.apiKey', 'api key'],
    ['auto.components.settings.tasks.search.skill', 'skill'],
    ['auto.components.settings.tasks.search.connect', 'connect']
  ])
)

export const getTasksPaneSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.tasks.search.12d2fdff3c', 'Task providers'),
    description: translate(
      'auto.components.settings.tasks.search.providersDescription',
      'Connect task providers, install the Linear agent skill, and choose what appears in Tasks.'
    ),
    keywords: getTasksPaneSearchKeywords()
  },
  {
    title: translate(
      'auto.components.settings.tasks.search.assignUnassignedGitHubIssuesTitle',
      'Assign unassigned GitHub issues to me when starting work'
    ),
    description: translate(
      'auto.components.settings.tasks.search.assignUnassignedGitHubIssuesDescription',
      'When you start a workspace from a GitHub issue that has no assignee, assign it to your signed-in GitHub account. Existing assignees are never changed. If assignment fails, the workspace is still created.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.tasks.search.assign', 'assign'),
      ...translateSearchKeyword('auto.components.settings.tasks.search.assignee', 'assignee'),
      ...translateSearchKeyword('auto.components.settings.tasks.search.unassigned', 'unassigned'),
      ...translateSearchKeyword('auto.components.settings.tasks.search.github', 'github'),
      ...translateSearchKeyword('auto.components.settings.tasks.search.start', 'start'),
      ...translateSearchKeyword('auto.components.settings.tasks.search.me', 'me')
    ]
  }
])
