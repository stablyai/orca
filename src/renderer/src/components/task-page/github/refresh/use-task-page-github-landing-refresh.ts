import type { TaskPageGitHubSearchPaginationModel } from '../listing/use-task-page-github-search-pagination'
import { useEffect } from 'react'
import { runTaskPageGitHubLandingRefresh } from './task-page-github-landing-refresh-run'
export function useTaskPageGitHubLandingRefresh(model: TaskPageGitHubSearchPaginationModel) {
  const {
    workItemsInvalidationNonce,
    selectedReposKey,
    sourceConsumedReposKey,
    taskSource,
    taskResumeApplied,
    githubMode,
    appliedTaskSearch,
    taskRefreshNonce,
    githubWorkItemMutationQueryKey,
    unreachableTaskSourceHostKey
  } = model
  useEffect(() => {
    return runTaskPageGitHubLandingRefresh(model)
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

  // Nonce rerenders must not cancel shared in-flight/trailing bookkeeping; only true unmount does.
  return model
}
export type TaskPageGitHubLandingRefreshModel = ReturnType<typeof useTaskPageGitHubLandingRefresh>
