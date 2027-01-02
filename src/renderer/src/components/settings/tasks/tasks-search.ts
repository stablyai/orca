import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchEntry } from '../search/settings-search'

export const DEFAULT_GITHUB_ISSUE_PROJECT_SETTING_ID = 'settings-tasks-default-github-issue-project'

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

export const getTaskProvidersSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('auto.components.settings.tasks.search.12d2fdff3c', 'Task providers'),
  description: translate(
    'auto.components.settings.tasks.search.providersDescription',
    'Connect task providers, install the Linear agent skill, and choose what appears in Tasks.'
  ),
  keywords: getTasksPaneSearchKeywords()
}))

export const getDefaultGitHubIssueProjectSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    targetSectionId: DEFAULT_GITHUB_ISSUE_PROJECT_SETTING_ID,
    title: translate(
      'settings.tasks.defaultGitHubIssueProject.title',
      'Default project for started tasks'
    ),
    description: translate(
      'settings.tasks.defaultGitHubIssueProject.description',
      'Preselect this project when starting a workspace from a GitHub issue. Pull requests always use their own repository.'
    ),
    keywords: searchKeywords([
      ['settings.tasks.defaultGitHubIssueProject.keywordDefaultProject', 'default project'],
      ['settings.tasks.defaultGitHubIssueProject.keywordHomeRepo', 'home repo'],
      ['settings.tasks.defaultGitHubIssueProject.keywordStartedTasks', 'started tasks'],
      ['auto.components.settings.tasks.search.c10ac2125e', 'github'],
      ['settings.tasks.defaultGitHubIssueProject.keywordIssues', 'issues'],
      ['settings.tasks.defaultGitHubIssueProject.keywordWorkspace', 'workspace'],
      ['settings.tasks.defaultGitHubIssueProject.keywordRepository', 'repository']
    ])
  })
)

export const getTasksPaneSearchEntries = createLocalizedCatalog(() => [
  getTaskProvidersSearchEntry(),
  getDefaultGitHubIssueProjectSearchEntry()
])
