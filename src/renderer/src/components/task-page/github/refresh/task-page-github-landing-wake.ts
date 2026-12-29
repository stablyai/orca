import { useAppStore } from '@/store/index'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { TaskSourceId } from '../../../../../../shared/work-items/task-providers'

/** Spends an entry into GitHub, or into a source the page hides and so shows GitHub instead. */
export function spendGitHubLandingEntry(
  visibleTaskSources: readonly TaskSourceId[] | undefined,
  fallbackProviders: readonly TaskSourceId[] = []
) {
  const sources = Array.isArray(visibleTaskSources) ? visibleTaskSources : fallbackProviders
  return useAppStore.getState().consumeTaskOpenAct('github', sources)
}

/** Prefers repos claimed by the GitHub source handler when mixed selections include other forges. */
export function resolveGitHubTargetRepos(
  selectedRepos: readonly Repo[],
  sourceConsumedRepos?: readonly Repo[]
): readonly Repo[] {
  return Array.isArray(sourceConsumedRepos) ? sourceConsumedRepos : selectedRepos
}

export function githubLandingIntent(query: string): string {
  return JSON.stringify([query, useAppStore.getState().taskRepoPickNonce])
}

export function resetEmptyGitHubLandingState(
  model: {
    taskRefreshNonce: number
    workItemsInvalidationNonce: number
    lastFetchedNonceRef: { current: number }
    lastFetchedInvalidationNonceRef: { current: number }
    settledLandingIntentRef: { current: string | null }
    pagesRef: { current: (unknown[] | null)[] }
    currentPageRef: { current: number }
    countedTotalPagesRef: { current: number | null }
    setPages: (pages: (never[] | null)[]) => void
    setCurrentPage: (page: number) => void
    setCountedTotalPages: (total: number | null) => void
    setProvenPageLimit: (limit: number | null) => void
    setTasksError: (error: string | null) => void
    setFailedCount: (count: number) => void
    setGithubUnavailable: (unavailable: boolean) => void
    setTasksLoading: (loading: boolean) => void
    setTasksRefreshing: (refreshing: boolean) => void
    setTasksFiltering: (filtering: boolean) => void
    setGithubListRevalidating: (revalidating: boolean) => void
    setLandingRequestKey: (key: string) => void
  },
  landingRequestKey: string,
  landingIntent: string
): void {
  model.lastFetchedNonceRef.current = model.taskRefreshNonce
  model.lastFetchedInvalidationNonceRef.current = model.workItemsInvalidationNonce
  model.settledLandingIntentRef.current = landingIntent
  model.pagesRef.current = [[]]
  model.currentPageRef.current = 0
  model.setPages([[]])
  model.setCurrentPage(0)
  model.setCountedTotalPages(null)
  model.countedTotalPagesRef.current = null
  model.setProvenPageLimit(null)
  model.setTasksError(null)
  model.setFailedCount(0)
  model.setGithubUnavailable(false)
  model.setTasksLoading(false)
  model.setTasksRefreshing(false)
  model.setTasksFiltering(false)
  model.setGithubListRevalidating(false)
  model.setLandingRequestKey(landingRequestKey)
}

export function resetInactiveGitHubLandingState(model: {
  settledLandingIntentRef: { current: string | null }
  setRetryingSourceKeys: (keys: Set<string>) => void
  setTasksRefreshing: (refreshing: boolean) => void
  setTasksFiltering: (filtering: boolean) => void
  setGithubListRevalidating: (revalidating: boolean) => void
}): void {
  model.settledLandingIntentRef.current = null
  model.setRetryingSourceKeys(new Set())
  model.setTasksRefreshing(false)
  model.setTasksFiltering(false)
  model.setGithubListRevalidating(false)
}

/**
 * A Refresh or Retry, or the user opening, searching or picking a one-repo list, may start its
 * stopped WSL distro. The intent is the query and the user's picks, so a re-run from background
 * state (a host probe, a resolved source context, a repo changed elsewhere) is no user act.
 */
export function taskPageGitHubLandingWake(
  {
    selectedRepos,
    settledLandingIntentRef
  }: {
    selectedRepos: readonly Repo[]
    settledLandingIntentRef: { current: string | null }
  },
  query: string,
  userRefresh: boolean,
  openedSource: TaskSourceId | null
): { intent: string; wake: { wakeWslDistro?: true } } {
  const intent = githubLandingIntent(query)
  // An entry the user made opens the list; a launch restore or a source flap shows it as it stands.
  if (settledLandingIntentRef.current === null && openedSource !== 'github') {
    settledLandingIntentRef.current = intent
  }
  const userAct = userRefresh || settledLandingIntentRef.current !== intent
  return {
    intent,
    wake: userRefresh || (userAct && selectedRepos.length === 1) ? { wakeWslDistro: true } : {}
  }
}
