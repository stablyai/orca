import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsSearchEntry } from '../search/settings-search'
import { searchKeywords } from '../search/settings-search-keywords'
import { getAutoRenameBranchSearchEntries } from './auto-rename-branch-search'

export const getBranchPrefixSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('auto.components.settings.git.search.25eac7e904', 'Branch prefix'),
  description: translate(
    'auto.components.settings.git.search.5ecd91c5ef',
    'Prefix added to branch names when creating worktrees.'
  ),
  keywords: searchKeywords([
    ['auto.components.settings.git.search.f83c8937c4', 'branch naming'],
    ['auto.components.settings.git.search.1d2fae1fa2', 'git username'],
    ['auto.components.settings.git.search.769ddd7f81', 'custom']
  ])
}))

export const getJiraIssueKeyCasingSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('auto.components.settings.git.search.f760fc929e', 'Jira issue key case'),
  description: translate(
    'auto.components.settings.git.search.jiraIssueKeyCasingDescription',
    'Choose PROJ-123 or proj-123 in suggested workspace and branch names. Existing and manually entered names stay unchanged.'
  ),
  keywords: searchKeywords([
    ['auto.components.settings.git.search.jira', 'jira'],
    ['auto.components.settings.git.search.issueKey', 'issue key'],
    ['auto.components.settings.git.search.f83c8937c4', 'branch naming'],
    ['auto.components.settings.git.search.uppercase', 'uppercase'],
    ['auto.components.settings.git.search.lowercase', 'lowercase']
  ])
}))

export function getJiraTitleLengthSearchEntry(t: Translate = translate): SettingsSearchEntry {
  return {
    title: t('auto.components.settings.GitPane.jiraTitleLength', 'Jira title length limit'),
    description: t(
      'auto.components.settings.GitPane.jiraTitleLengthDescription',
      'Characters of the Jira title to keep in suggested workspace and branch names. Leave blank to use the default.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.git.search.jira', 'jira'],
      ['auto.components.settings.git.search.f83c8937c4', 'branch naming'],
      ['auto.components.settings.git.search.jiraTitleSlug', 'title slug']
    ])
  }
}

export const getKeepLocalMainUpToDateSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate(
      'auto.components.settings.git.search.410e821889',
      'Update the local base branch'
    ),
    description: translate(
      'auto.components.settings.git.search.0e993bf00f',
      'Refresh the remote base and fast-forward the matching local branch when creating a workspace. Skip branches with uncommitted changes or local-only commits.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.git.search.e3e9adde59', 'main'],
      ['auto.components.settings.git.search.28192e3a63', 'master'],
      ['auto.components.settings.git.search.564942ffc5', 'origin/main'],
      ['auto.components.settings.git.search.6ee3cfff02', 'git diff'],
      ['auto.components.settings.git.search.c41e345153', 'behind main'],
      ['auto.components.settings.git.search.0849b571fe', 'up to date'],
      ['auto.components.settings.git.search.d9f70d51a0', 'stale main'],
      ['auto.components.settings.git.search.ab0e22c9f6', 'refresh local main'],
      ['auto.components.settings.git.search.de06e9d105', 'base ref'],
      ['auto.components.settings.git.search.bae91effdd', 'fresh base'],
      ['auto.components.settings.git.search.0c75583ca9', 'safely'],
      ['auto.components.settings.git.search.035134fcd9', 'worktree']
    ])
  })
)

export const getSourceControlGroupOrderSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate(
      'auto.components.settings.git.search.85983bb4f9',
      'Source control group order'
    ),
    description: translate(
      'auto.components.settings.git.search.sourceControlGroupOrderDescription',
      'Choose whether Staged Changes or Changes appear first in Source Control.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.git.search.groupOrder', 'group order'],
      ['auto.components.settings.git.search.changesFirst', 'changes first'],
      ['auto.components.settings.git.search.stagedFirst', 'staged first'],
      ['auto.components.settings.git.search.untrackedFirst', 'untracked first'],
      ['auto.components.settings.git.search.sourceControl', 'source control'],
      ['auto.components.settings.git.search.gitChanges', 'git changes']
    ])
  })
)

export const getDefaultCompareBaseSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('auto.components.settings.git.search.1ad8060ddc', 'Default comparison base'),
  description: translate(
    'auto.components.settings.git.search.compareAgainstUpstreamDescription',
    'Compare commits against the repository default or the branch’s upstream. If there’s no upstream, use the repository default. Override per worktree in Git. PR and rebase targets stay unchanged.'
  ),
  keywords: searchKeywords([
    ['auto.components.settings.git.search.compareBase', 'compare base'],
    ['auto.components.settings.git.search.defaultCompareBase', 'default compare base'],
    ['auto.components.settings.git.search.defaultBranch', 'default branch'],
    ['auto.components.settings.git.search.repositoryDefault', 'repository default'],
    ['auto.components.settings.git.search.branchUpstream', 'branch upstream'],
    ['auto.components.settings.git.search.currentBranch', 'current branch'],
    ['auto.components.settings.git.search.upstream', 'upstream'],
    ['auto.components.settings.git.search.localChanges', 'local changes'],
    ['auto.components.settings.git.search.originMaster', 'origin/master'],
    ['auto.components.settings.git.search.committedChanges', 'committed changes'],
    ['auto.components.settings.git.search.diffBase', 'diff base'],
    ['auto.components.settings.git.search.sourceControl', 'source control']
  ])
}))

export const getGitPaneSearchEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  getBranchPrefixSearchEntry(),
  getJiraIssueKeyCasingSearchEntry(),
  getJiraTitleLengthSearchEntry(),
  getKeepLocalMainUpToDateSearchEntry(),
  getSourceControlGroupOrderSearchEntry(),
  getDefaultCompareBaseSearchEntry(),
  ...getAutoRenameBranchSearchEntries()
])
