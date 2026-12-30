import type { TaskPageGroups } from '../../task-page-groups'

/** What the GitHub list rows read from the Tasks page groups. */
export type TaskPageGitHubRowGroups = {
  repoCatalog: Pick<TaskPageGroups['repoCatalog'], 'repos' | 'allWorktrees'>
  repoScope: Pick<TaskPageGroups['repoScope'], 'selectedRepos'>
  codeHostDetail: Pick<TaskPageGroups['codeHostDetail'], 'openGitHubDetailPage'>
  githubMutations: Pick<TaskPageGroups['githubMutations'], 'githubWorkItemMutation'>
  githubListing: Pick<
    TaskPageGroups['githubListing'],
    | 'filteredWorkItems'
    | 'githubListRows'
    | 'toggleGitHubPRLane'
    | 'showGitHubTaskSkeletons'
    | 'showPRManagementColumns'
    | 'githubTaskGridClass'
    | 'ensurePRChecksLoaded'
  >
  workspaceActions: Pick<
    TaskPageGroups['workspaceActions'],
    'handleUseWorkItem' | 'handleOpenOrUseGitHubWorkItem'
  >
}
