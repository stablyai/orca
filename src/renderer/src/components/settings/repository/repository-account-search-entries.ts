import type { Repo } from '../../../../../shared/repository/repo-types'
import type { SettingsSearchEntry } from '../search/settings-search'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../search/settings-search-keywords'

export function getRepositoryGitHubAccountSearchEntry(
  repo: Repo,
  t: Translate
): SettingsSearchEntry {
  return {
    title: t('auto.components.settings.repository.search.eefc3e51ef', 'GitHub account'),
    description: t(
      'auto.components.settings.repository.search.githubAccountDescription',
      'Bind a keyring gh login for this project’s GitHub API calls.'
    ),
    keywords: searchKeywords(
      [
        repo.displayName,
        ['auto.components.settings.repository.search.9dc60d7f6d', 'github'],
        ['auto.components.settings.repository.search.githubAccountKeyword', 'github account'],
        ['auto.components.settings.repository.search.ghAccount', 'gh account'],
        ['auto.components.settings.repository.search.login', 'login'],
        ['auto.components.settings.repository.search.token', 'token']
      ],
      t
    )
  }
}

export function getRepositoryClaudeAccountSearchEntry(
  repo: Repo,
  t: Translate
): SettingsSearchEntry {
  return {
    title: t('auto.components.settings.repository.search.claudeAccount', 'Claude Account'),
    description: t(
      'auto.components.settings.repository.search.claudeAccountDescription',
      'Choose which Claude account starts in this project.'
    ),
    keywords: searchKeywords(
      [
        repo.displayName,
        ['auto.components.settings.repository.search.claudeAccountKeyword', 'claude account'],
        ['auto.components.settings.repository.search.claudeAccountsKeyword', 'claude accounts'],
        ['auto.components.settings.repository.search.accountsKeyword', 'accounts']
      ],
      t
    )
  }
}
