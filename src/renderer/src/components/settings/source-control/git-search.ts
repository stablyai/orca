import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchEntry } from '../search/settings-search'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { getAutoRenameBranchSearchEntries } from './auto-rename-branch-search'
import {
  getSyncWorkspaceStatusFromPRDescription,
  getSyncWorkspaceStatusFromPRKeywords,
  getSyncWorkspaceStatusFromPRTitle
} from './sync-workspace-status-from-pr-setting'

export const getBranchPrefixSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('auto.components.settings.git.search.25eac7e904', 'Branch prefix'),
  description: translate(
    'auto.components.settings.git.search.5ecd91c5ef',
    'Prefix added to branch names when creating worktrees.'
  ),
  keywords: [
    ...translateSearchKeyword('auto.components.settings.git.search.f83c8937c4', 'branch naming'),
    ...translateSearchKeyword('auto.components.settings.git.search.1d2fae1fa2', 'git username'),
    ...translateSearchKeyword('auto.components.settings.git.search.769ddd7f81', 'custom')
  ]
}))

export const getJiraIssueKeyCasingSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('auto.components.settings.git.search.f760fc929e', 'Jira issue key case'),
  description: translate(
    'auto.components.settings.git.search.jiraIssueKeyCasingDescription',
    'Choose PROJ-123 or proj-123 in suggested workspace and branch names. Existing and manually entered names stay unchanged.'
  ),
  keywords: [
    ...translateSearchKeyword('auto.components.settings.git.search.jira', 'jira'),
    ...translateSearchKeyword('auto.components.settings.git.search.issueKey', 'issue key'),
    ...translateSearchKeyword('auto.components.settings.git.search.f83c8937c4', 'branch naming'),
    ...translateSearchKeyword('auto.components.settings.git.search.uppercase', 'uppercase'),
    ...translateSearchKeyword('auto.components.settings.git.search.lowercase', 'lowercase')
  ]
}))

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
    keywords: [
      ...translateSearchKeyword('auto.components.settings.git.search.e3e9adde59', 'main'),
      ...translateSearchKeyword('auto.components.settings.git.search.28192e3a63', 'master'),
      ...translateSearchKeyword('auto.components.settings.git.search.564942ffc5', 'origin/main'),
      ...translateSearchKeyword('auto.components.settings.git.search.6ee3cfff02', 'git diff'),
      ...translateSearchKeyword('auto.components.settings.git.search.c41e345153', 'behind main'),
      ...translateSearchKeyword('auto.components.settings.git.search.0849b571fe', 'up to date'),
      ...translateSearchKeyword('auto.components.settings.git.search.d9f70d51a0', 'stale main'),
      ...translateSearchKeyword(
        'auto.components.settings.git.search.ab0e22c9f6',
        'refresh local main'
      ),
      ...translateSearchKeyword('auto.components.settings.git.search.de06e9d105', 'base ref'),
      ...translateSearchKeyword('auto.components.settings.git.search.bae91effdd', 'fresh base'),
      ...translateSearchKeyword('auto.components.settings.git.search.0c75583ca9', 'safely'),
      ...translateSearchKeyword('auto.components.settings.git.search.035134fcd9', 'worktree')
    ]
  })
)

export const getSyncWorkspaceStatusFromPRSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: getSyncWorkspaceStatusFromPRTitle(),
    description: getSyncWorkspaceStatusFromPRDescription(),
    keywords: getSyncWorkspaceStatusFromPRKeywords()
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
    keywords: [
      ...translateSearchKeyword('auto.components.settings.git.search.groupOrder', 'group order'),
      ...translateSearchKeyword(
        'auto.components.settings.git.search.changesFirst',
        'changes first'
      ),
      ...translateSearchKeyword('auto.components.settings.git.search.stagedFirst', 'staged first'),
      ...translateSearchKeyword(
        'auto.components.settings.git.search.untrackedFirst',
        'untracked first'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.git.search.sourceControl',
        'source control'
      ),
      ...translateSearchKeyword('auto.components.settings.git.search.gitChanges', 'git changes')
    ]
  })
)

export const getDefaultCompareBaseSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('auto.components.settings.git.search.1ad8060ddc', 'Default comparison base'),
  description: translate(
    'auto.components.settings.git.search.compareAgainstUpstreamDescription',
    'Compare commits against the repository default or the branch’s upstream. If there’s no upstream, use the repository default. Override per worktree in Git. PR and rebase targets stay unchanged.'
  ),
  keywords: [
    ...translateSearchKeyword('auto.components.settings.git.search.compareBase', 'compare base'),
    ...translateSearchKeyword(
      'auto.components.settings.git.search.defaultCompareBase',
      'default compare base'
    ),
    ...translateSearchKeyword(
      'auto.components.settings.git.search.defaultBranch',
      'default branch'
    ),
    ...translateSearchKeyword(
      'auto.components.settings.git.search.repositoryDefault',
      'repository default'
    ),
    ...translateSearchKeyword(
      'auto.components.settings.git.search.branchUpstream',
      'branch upstream'
    ),
    ...translateSearchKeyword(
      'auto.components.settings.git.search.currentBranch',
      'current branch'
    ),
    ...translateSearchKeyword('auto.components.settings.git.search.upstream', 'upstream'),
    ...translateSearchKeyword('auto.components.settings.git.search.localChanges', 'local changes'),
    ...translateSearchKeyword('auto.components.settings.git.search.originMaster', 'origin/master'),
    ...translateSearchKeyword(
      'auto.components.settings.git.search.committedChanges',
      'committed changes'
    ),
    ...translateSearchKeyword('auto.components.settings.git.search.diffBase', 'diff base'),
    ...translateSearchKeyword('auto.components.settings.git.search.sourceControl', 'source control')
  ]
}))

export const getGitPaneSearchEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  getBranchPrefixSearchEntry(),
  getJiraIssueKeyCasingSearchEntry(),
  getKeepLocalMainUpToDateSearchEntry(),
  getSyncWorkspaceStatusFromPRSearchEntry(),
  getSourceControlGroupOrderSearchEntry(),
  getDefaultCompareBaseSearchEntry(),
  ...getAutoRenameBranchSearchEntries()
])
