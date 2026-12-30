import { useTaskPageGitHubListProjection } from './use-task-page-github-list-projection'
import { useTaskPageGitHubSearchPagination } from './use-task-page-github-search-pagination'
import { useTaskPageGitHubLandingRefresh } from '../refresh/use-task-page-github-landing-refresh'
import { useTaskPageGitHubQuietRefreshScope } from '../refresh/use-task-page-github-quiet-refresh'
import { useTaskPageGitHubQuietRefreshEffect } from '../refresh/use-task-page-github-quiet-refresh-effect'
import { useTaskPageSearchActions } from '../../use-task-page-search-actions'
import { useTaskPageGitHubViewerPullRequests } from '../viewer-pull-requests/use-task-page-github-viewer-pull-requests'
import type { TaskPageGroups } from '../../task-page-groups'

/** The GitHub list's rows, paging, refreshes and search, run in the order their effects rely on. */
export function useTaskPageGitHubListActivity(
  groups: Pick<
    TaskPageGroups,
    | 'repoCatalog'
    | 'repoScope'
    | 'listOptions'
    | 'sourceState'
    | 'sourceHosts'
    | 'resumeState'
    | 'githubModeState'
    | 'githubSearch'
    | 'githubPages'
    | 'githubScroll'
    | 'githubLoad'
    | 'githubCache'
    | 'githubSources'
    | 'githubMutations'
  >
) {
  const githubListing = useTaskPageGitHubListProjection(groups)
  const githubPaging = useTaskPageGitHubSearchPagination(groups)
  useTaskPageGitHubLandingRefresh(groups)
  const quietRefresh = useTaskPageGitHubQuietRefreshScope(groups)
  useTaskPageGitHubQuietRefreshEffect({ ...groups, quietRefresh })
  const githubViewer = useTaskPageGitHubViewerPullRequests(groups)
  const githubSearchActions = useTaskPageSearchActions({ ...groups, githubPaging })
  return { githubListing, githubPaging, githubSearchActions, githubViewer }
}
