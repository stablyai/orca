import type { TaskPageGroups } from '../../task-page-groups'
import { useAppStoreKey } from '@/store/use-app-store-keys'

type LandingRequestInput = Pick<
  TaskPageGroups['githubLoad'],
  'selectedReposKey' | 'taskRefreshNonce'
> &
  Pick<TaskPageGroups['githubSearch'], 'appliedTaskSearch'> &
  Pick<TaskPageGroups['repoCatalog'], 'workItemsInvalidationNonce'> & {
    sourceConsumedReposKey?: string
  }

/** The request a landing run dispatches for these inputs; until a run records it, that request is owed. */
export function taskPageGitHubLandingRequestKey(input: LandingRequestInput): string {
  return JSON.stringify([
    input.selectedReposKey,
    input.sourceConsumedReposKey ?? '',
    input.appliedTaskSearch,
    input.taskRefreshNonce,
    input.workItemsInvalidationNonce
  ])
}

/**
 * Whether the selected GitHub collection is still waiting for its answer. Never pending outside GitHub items or with
 * no selected owner. Otherwise pending while the landing request dispatched for an unanswered collection is in flight,
 * or, with no accepted answer for the selected scope, while that request is owed or a selected owner's source save is
 * pending. An answer is accepted data: page one needs every selected row's cache entry (an empty list included).
 */
export function useTaskPageGitHubListPending(
  groups: Pick<
    TaskPageGroups,
    | 'repoCatalog'
    | 'repoScope'
    | 'sourceState'
    | 'githubModeState'
    | 'githubSearch'
    | 'githubPages'
    | 'githubLoad'
    | 'githubCache'
  >
): boolean {
  const { selectedRepos } = groups.repoScope
  const { sourceConsumedRepos, sourceConsumedReposKey } = groups.sourceState
  const { pages, currentPage } = groups.githubPages
  const { tasksLoading, landingRequestKey, selectedReposKey, taskRefreshNonce } = groups.githubLoad
  const { selectedWorkItemsCacheEntries } = groups.githubCache
  // Why a store selector: a save's begin and settlement publish repos/nonce, and retirement runs inside that publication.
  const savePending = useAppStoreKey('githubSourceCollections', (githubSourceCollections) =>
    selectedRepos.some((repo) => githubSourceCollections.saving(repo))
  )
  if (
    groups.sourceState.taskSource !== 'github' ||
    groups.githubModeState.githubMode !== 'items' ||
    selectedRepos.length === 0 ||
    (Array.isArray(sourceConsumedRepos) && sourceConsumedRepos.length === 0)
  ) {
    return false
  }
  // Why: contributors' entries land before the aggregate publishes its page, so its own request decides until then.
  if (tasksLoading) {
    return true
  }
  const answered =
    currentPage > 0
      ? Boolean(pages[currentPage])
      : selectedWorkItemsCacheEntries.length > 0 &&
        selectedWorkItemsCacheEntries.every((entry) => Boolean(entry?.data))
  const owed =
    landingRequestKey !==
    taskPageGitHubLandingRequestKey({
      selectedReposKey,
      sourceConsumedReposKey,
      appliedTaskSearch: groups.githubSearch.appliedTaskSearch,
      taskRefreshNonce,
      workItemsInvalidationNonce: groups.repoCatalog.workItemsInvalidationNonce
    })
  return !answered && (owed || savePending)
}
