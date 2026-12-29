import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchEntry } from '../search/settings-search'
import { searchKeywords } from '../search/settings-search-keywords'
import {
  getPRAutoRefreshDescription,
  getPRAutoRefreshTitle,
  PR_AUTO_REFRESH_KEYWORDS
} from './pr-auto-refresh-search'
import { getGitHubMergeQueueSearchEntry } from './github-merge-queue-search'

export const getGitHubApiBudgetSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('auto.components.settings.git.search.52d52b099d', 'GitHub API budget'),
  description: translate(
    'auto.components.settings.git.search.1139f61512',
    'Current GitHub CLI REST, Search, and GraphQL rate limits.'
  ),
  keywords: searchKeywords([
    ['auto.components.settings.git.search.d088806071', 'github'],
    ['auto.components.settings.git.search.16f53f7323', 'gh'],
    ['auto.components.settings.git.search.65b69d9f80', 'graphql'],
    ['auto.components.settings.git.search.b7e52124c7', 'rate limit'],
    ['auto.components.settings.git.search.40f9b815fd', 'api budget']
  ])
}))

export const getGitLabApiBudgetSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('auto.components.settings.git.search.b7562365cd', 'GitLab API budget'),
  description: translate(
    'auto.components.settings.git.search.2b4a72885d',
    'Current GitLab CLI REST rate-limit headers when available.'
  ),
  keywords: searchKeywords([
    ['auto.components.settings.git.search.4808f065b3', 'gitlab'],
    ['auto.components.settings.git.search.ead733645f', 'glab'],
    ['auto.components.settings.git.search.b7e52124c7', 'rate limit'],
    ['auto.components.settings.git.search.40f9b815fd', 'api budget']
  ])
}))

export const getGitProviderApiBudgetSearchEntries = createLocalizedCatalog(
  (): SettingsSearchEntry[] => [
    {
      title: getPRAutoRefreshTitle(),
      description: getPRAutoRefreshDescription(),
      keywords: PR_AUTO_REFRESH_KEYWORDS
    },
    getGitHubMergeQueueSearchEntry(),
    getGitHubApiBudgetSearchEntry(),
    getGitLabApiBudgetSearchEntry()
  ]
)
