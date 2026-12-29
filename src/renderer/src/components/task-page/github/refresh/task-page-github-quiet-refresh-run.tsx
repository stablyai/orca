import type { useTaskPageGitHubQuietRefreshScope } from './use-task-page-github-quiet-refresh'
import type { TaskPageGroups } from '../../task-page-groups'
import { appStoreActions } from '@/store/actions'
import {
  getOrCreateQuietRevalidateState,
  beginTaskPageQuietRevalidateRun,
  finishTaskPageQuietRevalidateRun
} from '@/store/github/task-records/task-page-github-work-item-quiet-state'
import { taskPageGitHubItemKey } from '@/store/github/task-records/task-page-github-work-item-mutation-keys'
import { getTaskPageGitHubConfirmedAuthorityItemKeys } from '@/store/github/task-records/task-page-github-work-item-mutation-registry'
import {
  clearTaskPageGitHubAuthorityAbsentFromLoadedItems,
  getTaskPageGitHubRevalidatableAuthorityItemKeys
} from '@/components/task-page/github/refresh/task-page-github-work-item-authority-refresh'
import {
  isTaskPageQuietRevalidateQueryCurrent,
  isTaskPageQuietRevalidateRunCurrent,
  processTaskPageQuietRevalidateSettle,
  getTaskPageQuietRevalidateBackoffAttempt
} from '@/components/task-page/github/refresh/task-page-github-work-item-quiet-revalidate'
import {
  reapplyPendingTaskPageGitHubMutationsToCache,
  reconcileTaskPagePagesAfterQuietRefresh
} from '@/components/task-page/github/mutations/task-page-github-work-item-mutation-pages'
import {
  LAG_WALL_BUDGET_MS,
  MAX_LAG_TRAILS,
  LAG_BACKOFF_MS
} from '@/components/task-page/github/refresh/task-page-github-work-item-quiet-adopt'
import { stripRepoQualifiers } from '../../../../../../shared/work-items/task-query'
import { getTaskPageRepoSourceContext } from '../../../../lib/work-items/task-repo-source-context'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import { taskPageToGitHubApiPage } from '../../../../../../shared/work-items/work-item-pagination'
import { useAppStore } from '@/store/index'
export type TaskPageGitHubQuietRefreshGroups = Pick<
  TaskPageGroups,
  | 'repoScope'
  | 'sourceState'
  | 'githubModeState'
  | 'githubSearch'
  | 'githubPages'
  | 'githubLoad'
  | 'githubMutations'
> & { quietRefresh: ReturnType<typeof useTaskPageGitHubQuietRefreshScope> }

export function runTaskPageGitHubQuietRefresh(groups: TaskPageGitHubQuietRefreshGroups) {
  const { selectedRepos } = groups.repoScope
  const { taskSource, sourceConsumedRepos } = groups.sourceState
  const { githubMode } = groups.githubModeState
  const { appliedTaskSearch } = groups.githubSearch
  const { githubPerRepoPageLimit, githubPageSize, setPages, pagesRef, currentPageRef } =
    groups.githubPages
  const { quietRefreshNonce, setQuietRefreshNonce, hardRefreshEpochRef } = groups.githubLoad
  const { githubWorkItemMutationQueryKey } = groups.githubMutations
  const {
    quietRevalidateMountedRef,
    quietRevalidateOwnerRef,
    quietRevalidateScopeRef,
    quietRevalidateRoutingKey
  } = groups.quietRefresh
  const { fetchWorkItemsAcrossRepos, fetchWorkItemsNextPage } = appStoreActions
  if (quietRefreshNonce === 0) {
    return
  }
  if (taskSource !== 'github' || githubMode !== 'items' || selectedRepos.length === 0) {
    return
  }
  const targetRepos = Array.isArray(sourceConsumedRepos) ? sourceConsumedRepos : selectedRepos
  if (targetRepos.length === 0) {
    return
  }
  const quietState = getOrCreateQuietRevalidateState(githubWorkItemMutationQueryKey)
  const loadedItemKeys = new Set(
    pagesRef.current.flatMap((page) =>
      (page ?? []).map((item) => taskPageGitHubItemKey(item.repoId, item.id))
    )
  )
  clearTaskPageGitHubAuthorityAbsentFromLoadedItems(loadedItemKeys)
  if (getTaskPageGitHubConfirmedAuthorityItemKeys().size === 0) {
    return
  }
  const quietRunGeneration = beginTaskPageQuietRevalidateRun(
    quietState,
    quietRevalidateOwnerRef.current
  )
  if (quietRunGeneration === null) {
    return
  }
  quietState.fetchStartedAtGeneration = quietState.dirtyGeneration
  const scopeGeneration = quietRevalidateScopeRef.current.generation
  const hardRefreshEpoch = hardRefreshEpochRef.current
  const isCurrentMutationQuery = (): boolean =>
    isTaskPageQuietRevalidateQueryCurrent(
      quietRevalidateScopeRef.current,
      githubWorkItemMutationQueryKey
    )
  const isCurrentScope = (): boolean =>
    isTaskPageQuietRevalidateRunCurrent(
      quietRevalidateScopeRef.current,
      githubWorkItemMutationQueryKey,
      scopeGeneration,
      hardRefreshEpoch,
      hardRefreshEpochRef.current,
      quietRevalidateRoutingKey
    )
  const q = stripRepoQualifiers(appliedTaskSearch.trim())
  const authorityItemKeys = getTaskPageGitHubRevalidatableAuthorityItemKeys(
    githubWorkItemMutationQueryKey
  )
  const snapshotPages = pagesRef.current
  const snapshotCurrentPage = currentPageRef.current
  const authorityPage = snapshotPages.findIndex((page) =>
    page?.some((item) => authorityItemKeys.has(taskPageGitHubItemKey(item.repoId, item.id)))
  )
  const quietPage = authorityPage !== -1 ? authorityPage : snapshotCurrentPage
  const visiblePage = snapshotCurrentPage > quietPage ? snapshotCurrentPage : undefined
  const repoArgs = targetRepos.map((r) => ({
    repoId: r.id,
    path: r.path,
    executionHostId: r.executionHostId,
    sourceContext: getTaskPageRepoSourceContext(r, 'github')
  }))
  const sourceContextByRepoId = new Map(repoArgs.map((r) => [r.repoId, r.sourceContext] as const))
  // Only acknowledge rows belonging to repos actually queried by this route.
  const pageItemKeys = (page: number): Set<string> =>
    new Set(
      (snapshotPages[page] ?? [])
        .filter((item) => sourceContextByRepoId.has(item.repoId))
        .map((item) => taskPageGitHubItemKey(item.repoId, item.id))
    )
  const authorityPageItemKeys = pageItemKeys(quietPage)
  const visiblePageItemKeys = visiblePage === undefined ? undefined : pageItemKeys(visiblePage)
  const revalidatedItemKeys = new Set([...authorityPageItemKeys, ...(visiblePageItemKeys ?? [])])
  const fetchQuietPage = (page: number): Promise<GitHubWorkItem[] | undefined> =>
    page === 0
      ? fetchWorkItemsAcrossRepos(repoArgs, githubPerRepoPageLimit, githubPageSize, q, {
          force: true,
          noCache: true,
          requireComplete: true,
          allowStaleFallback: false
        }).then((result) => {
          if (!result) {
            return undefined
          }
          if (result.failedCount > 0 || result.githubUnavailable) {
            throw new Error('GitHub quiet revalidate did not receive a fresh complete result.')
          }
          return result.items
        })
      : fetchWorkItemsNextPage(
          repoArgs,
          githubPerRepoPageLimit,
          githubPageSize,
          q,
          taskPageToGitHubApiPage(page),
          {
            noCache: true,
            requireComplete: true
          }
        ).then((result) => {
          if (!result) {
            return undefined
          }
          if (result.failedCount > 0 || result.errorTypes.length > 0) {
            throw new Error('GitHub quiet revalidate did not receive a complete page result.')
          }
          return result.items
        })
  const quietFetch = Promise.all([
    fetchQuietPage(quietPage),
    ...(visiblePage === undefined ? [] : [fetchQuietPage(visiblePage)])
  ]).then(([authorityItems, visibleItems]) => ({
    authorityItems,
    visibleItems
  }))
  let networkRetryDelay: number | null = null
  void quietFetch
    .then(async ({ authorityItems, visibleItems }) => {
      if (!authorityItems || (visiblePage !== undefined && !visibleItems)) {
        return
      }
      // Skip unmounted/stale renderer writes but settle shared quietState so trailing work cannot be stranded.
      if (!quietRevalidateMountedRef.current || !isCurrentScope()) {
        return
      }
      let fetchedVisiblePage = visiblePage
      let fetchedVisibleItems = visibleItems
      let fetchedVisiblePageItemKeys = visiblePageItemKeys
      const latestVisiblePage =
        currentPageRef.current > quietPage ? currentPageRef.current : undefined
      if (latestVisiblePage !== undefined && latestVisiblePage !== fetchedVisiblePage) {
        fetchedVisiblePage = latestVisiblePage
        const latestVisiblePageItemKeys = new Set(
          (pagesRef.current[latestVisiblePage] ?? [])
            .filter((item) => sourceContextByRepoId.has(item.repoId))
            .map((item) => taskPageGitHubItemKey(item.repoId, item.id))
        )
        fetchedVisiblePageItemKeys = latestVisiblePageItemKeys
        fetchedVisibleItems = await fetchQuietPage(latestVisiblePage)
        if (!fetchedVisibleItems) {
          return
        }
        for (const itemKey of latestVisiblePageItemKeys) {
          revalidatedItemKeys.add(itemKey)
        }
        if (!quietRevalidateMountedRef.current || !isCurrentScope()) {
          return
        }
      }
      const liveVisiblePage =
        currentPageRef.current > quietPage ? currentPageRef.current : undefined
      const liveVisibleItems =
        liveVisiblePage === undefined
          ? undefined
          : liveVisiblePage === fetchedVisiblePage
            ? fetchedVisibleItems
            : (pagesRef.current[liveVisiblePage] ?? [])
      const liveVisiblePageItemKeys =
        liveVisiblePage === undefined
          ? undefined
          : new Set(
              (pagesRef.current[liveVisiblePage] ?? []).map((item) =>
                taskPageGitHubItemKey(item.repoId, item.id)
              )
            )
      quietState.networkFailureAttempts = 0
      const revalidatedItems = [
        ...authorityItems,
        ...(visibleItems ?? []),
        ...(fetchedVisiblePage === visiblePage ? [] : (fetchedVisibleItems ?? []))
      ]
      reapplyPendingTaskPageGitHubMutationsToCache({
        items: revalidatedItems,
        patchWorkItem: useAppStore.getState().patchWorkItem,
        sourceContextByRepoId
      })
      const settle = processTaskPageQuietRevalidateSettle({
        queryKey: githubWorkItemMutationQueryKey,
        networkItems: revalidatedItems,
        patchWorkItem: useAppStore.getState().patchWorkItem,
        sourceContextByRepoId,
        revalidatedItemKeys
      })
      const networkItemKeys = new Set(
        authorityItems.map((item) => taskPageGitHubItemKey(item.repoId, item.id))
      )
      const visibleNetworkItemKeys = new Set(
        (liveVisibleItems ?? []).map((item) => taskPageGitHubItemKey(item.repoId, item.id))
      )
      const fetchedVisibleNetworkItemKeys = new Set(
        (fetchedVisibleItems ?? []).map((item) => taskPageGitHubItemKey(item.repoId, item.id))
      )
      const membershipChanged =
        networkItemKeys.size !== authorityPageItemKeys.size ||
        [...networkItemKeys].some((key) => !authorityPageItemKeys.has(key)) ||
        (fetchedVisiblePageItemKeys !== undefined &&
          (fetchedVisibleNetworkItemKeys.size !== fetchedVisiblePageItemKeys.size ||
            [...fetchedVisibleNetworkItemKeys].some(
              (key) => !fetchedVisiblePageItemKeys.has(key)
            ))) ||
        (liveVisiblePageItemKeys !== undefined &&
          (visibleNetworkItemKeys.size !== liveVisiblePageItemKeys.size ||
            [...visibleNetworkItemKeys].some((key) => !liveVisiblePageItemKeys.has(key))))
      const reconciledPages = reconcileTaskPagePagesAfterQuietRefresh({
        pages: pagesRef.current,
        queryKey: githubWorkItemMutationQueryKey,
        authorityPage: quietPage,
        authorityItems,
        membershipChanged,
        ...(liveVisiblePage === undefined || liveVisibleItems === undefined
          ? {}
          : {
              visiblePage: liveVisiblePage,
              visibleItems: liveVisibleItems
            })
      })
      pagesRef.current = reconciledPages
      setPages(reconciledPages)
      const attempts = getTaskPageQuietRevalidateBackoffAttempt(quietState.lagSkipAttempts.values())
      const wallExceeded =
        quietState.lastConfirmAt > 0 && Date.now() - quietState.lastConfirmAt > LAG_WALL_BUDGET_MS
      // Always revalidate new queued mutations; attempt/time budgets bound lag retries only.
      const hasQueuedWork =
        quietState.trailingQueued ||
        [...getTaskPageGitHubRevalidatableAuthorityItemKeys(githubWorkItemMutationQueryKey)].some(
          (itemKey) =>
            !revalidatedItemKeys.has(itemKey) &&
            reconciledPages.some((page) =>
              page?.some((item) => taskPageGitHubItemKey(item.repoId, item.id) === itemKey)
            )
        )
      quietState.trailingQueued = false
      const lagTrail = settle.needTrailing && attempts < MAX_LAG_TRAILS && !wallExceeded
      if ((hasQueuedWork || lagTrail) && quietRevalidateMountedRef.current) {
        const delay = hasQueuedWork
          ? 0
          : (LAG_BACKOFF_MS[Math.min(attempts, LAG_BACKOFF_MS.length - 1)] ?? 500)
        window.setTimeout(() => {
          if (quietRevalidateMountedRef.current && isCurrentScope()) {
            setQuietRefreshNonce((current) => current + 1)
          }
        }, delay)
      }
    })
    .catch((err) => {
      // Quiet revalidate soft-fails; keep optimistic/sticky state.
      console.error('Quiet GitHub work-item revalidate failed:', err)
      if (quietRevalidateMountedRef.current && isCurrentScope()) {
        quietState.networkFailureAttempts += 1
        if (quietState.networkFailureAttempts <= 2) {
          networkRetryDelay =
            LAG_BACKOFF_MS[quietState.networkFailureAttempts - 1] ?? LAG_BACKOFF_MS[0]
        }
      }
    })
    .finally(() => {
      if (
        !finishTaskPageQuietRevalidateRun(
          quietState,
          quietRevalidateOwnerRef.current,
          quietRunGeneration
        )
      ) {
        return
      }
      // Drain shared trailing work even across routing-only changes; update only while this mutation query remains mounted/current.
      if (
        quietState.trailingQueued &&
        quietRevalidateMountedRef.current &&
        isCurrentMutationQuery()
      ) {
        quietState.trailingQueued = false
        setQuietRefreshNonce((current) => current + 1)
      } else if (
        networkRetryDelay !== null &&
        quietRevalidateMountedRef.current &&
        isCurrentScope()
      ) {
        window.setTimeout(() => {
          if (quietRevalidateMountedRef.current && isCurrentScope()) {
            setQuietRefreshNonce((current) => current + 1)
          }
        }, networkRetryDelay)
      }
    })
}
