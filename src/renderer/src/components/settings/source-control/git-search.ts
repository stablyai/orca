import { getAutoRenameBranchSearchEntries } from './auto-rename-branch-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getGitPaneSearchEntries = createLocalizedCatalog(() => [
  {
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
  },
  {
    title: translate('auto.components.settings.git.search.f760fc929e', 'Jira key casing'),
    description: translate(
      'auto.components.settings.git.search.jiraIssueKeyCasingDescription',
      'Casing of the Jira issue key in the workspace and branch names Orca suggests for new Jira-linked workspaces, such as PROJ-123-fix-login instead of proj-123-fix-login. Existing workspaces and names you type are never changed.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.git.search.jira', 'jira'),
      ...translateSearchKeyword('auto.components.settings.git.search.issueKey', 'issue key'),
      ...translateSearchKeyword('auto.components.settings.git.search.f83c8937c4', 'branch naming'),
      ...translateSearchKeyword('auto.components.settings.git.search.uppercase', 'uppercase'),
      ...translateSearchKeyword('auto.components.settings.git.search.lowercase', 'lowercase')
    ]
  },
  {
    title: translate(
      'auto.components.settings.git.search.410e821889',
      'Keep local main up to date'
    ),
    description: translate(
      'auto.components.settings.git.search.0e993bf00f',
      'When you create a workspace, Orca refreshes the remote base and safely fast-forwards your matching local branch, such as main or master. This keeps commands like git diff main...HEAD from comparing against stale history. Orca skips the update if that branch has uncommitted changes or local-only commits.'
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
  },
  {
    title: translate(
      'auto.components.settings.git.search.syncWorkspaceStatusFromPR',
      'Sync board status with pull requests'
    ),
    description: translate(
      'auto.components.settings.git.search.syncWorkspaceStatusFromPRDescription',
      'Moves a workspace on the board when its linked pull request changes: a draft stays In progress, an open pull request goes to In review, and a merged or closed one goes to Done. A card you move yourself stays put until the pull request changes again. Turning this on also moves workspaces whose pull request already changed.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.git.search.board', 'board'),
      ...translateSearchKeyword(
        'auto.components.settings.git.search.workspaceStatus',
        'workspace status'
      ),
      ...translateSearchKeyword('auto.components.settings.git.search.pullRequest', 'pull request'),
      ...translateSearchKeyword('auto.components.settings.git.search.merged', 'merged'),
      ...translateSearchKeyword('auto.components.settings.git.search.done', 'done'),
      ...translateSearchKeyword('auto.components.settings.git.search.inReview', 'in review'),
      ...translateSearchKeyword('auto.components.settings.git.search.kanban', 'kanban'),
      ...translateSearchKeyword('auto.components.settings.git.search.sync', 'sync')
    ]
  },
  {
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
  },
  {
    title: translate('auto.components.settings.git.search.1ad8060ddc', 'Default compare base'),
    description: translate(
      'auto.components.settings.git.search.compareAgainstUpstreamDescription',
      "Choose which base Source Control uses by default for committed-change comparisons. Branch upstream follows the current branch automatically and falls back to the repository default branch when no upstream exists. You can still change the compare base per worktree from that worktree's Git panel. Pull Request and rebase targets don't change."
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
      ...translateSearchKeyword(
        'auto.components.settings.git.search.localChanges',
        'local changes'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.git.search.originMaster',
        'origin/master'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.git.search.committedChanges',
        'committed changes'
      ),
      ...translateSearchKeyword('auto.components.settings.git.search.diffBase', 'diff base'),
      ...translateSearchKeyword(
        'auto.components.settings.git.search.sourceControl',
        'source control'
      )
    ]
  },
  ...getAutoRenameBranchSearchEntries()
])
