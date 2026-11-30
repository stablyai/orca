import type { TaskPageComposerActionsModel } from '../../use-task-page-composer-actions'

/** What the GitHub list rows read from the Tasks page model. */
export type TaskPageGitHubRowsModel = Pick<
  TaskPageComposerActionsModel,
  | 'repos'
  | 'allWorktrees'
  | 'selectedRepos'
  | 'openGitHubDetailPage'
  | 'githubWorkItemMutation'
  | 'githubListRows'
  | 'toggleGitHubPRLane'
  | 'showGitHubTaskSkeletons'
  | 'showPRManagementColumns'
  | 'githubTaskGridClass'
  | 'ensurePRChecksLoaded'
  | 'handleUseWorkItem'
  | 'handleOpenOrUseGitHubWorkItem'
>
