import { useEffect } from 'react'
import type { TaskPageGroups } from '../../task-page-groups'
import { runTaskPageGitHubLandingRefresh } from './task-page-github-landing-refresh-run'
export type TaskPageGitHubLandingRefreshGroups = Pick<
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
  | 'githubSources'
  | 'githubMutations'
>

export function useTaskPageGitHubLandingRefresh(groups: TaskPageGitHubLandingRefreshGroups) {
  const { workItemsInvalidationNonce } = groups.repoCatalog
  const { taskSource, sourceConsumedReposKey } = groups.sourceState
  const { unreachableTaskSourceHostKey } = groups.sourceHosts
  const { taskResumeApplied } = groups.resumeState
  const { githubMode } = groups.githubModeState
  const { appliedTaskSearch } = groups.githubSearch
  const { selectedReposKey, taskRefreshNonce } = groups.githubLoad
  const { githubWorkItemMutationQueryKey } = groups.githubMutations
  useEffect(() => {
    return runTaskPageGitHubLandingRefresh(groups)
    // Why: selectedReposKey + sourceConsumedReposKey cover every repo field and routing change read by the request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selectedReposKey,
    sourceConsumedReposKey,
    appliedTaskSearch,
    taskRefreshNonce,
    taskSource,
    githubMode,
    workItemsInvalidationNonce,
    taskResumeApplied,
    githubWorkItemMutationQueryKey,
    unreachableTaskSourceHostKey
  ])
}
