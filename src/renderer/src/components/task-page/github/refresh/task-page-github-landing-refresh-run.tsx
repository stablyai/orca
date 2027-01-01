import { appStoreActions } from '@/store/actions'
import { stripRepoQualifiers } from '../../../../../../shared/work-items/task-query'
import { useAppStore } from '@/store/index'
import {
  taskPageGitHubResumeCache,
  TASK_PAGE_GITHUB_RESUME_FRESH_MS
} from '@/store/github/sources/task-page-github-resume-cache'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import { getTaskPageRepoSourceContext } from '../../../../lib/work-items/task-repo-source-context'
import { getTaskPageGitHubRepoArgs } from '@/components/task-page/task-page-source-context'
import {
  limitWorkItems,
  sortWorkItemsByRecency
} from '../../../../../../shared/work-items/work-item-order'
import { taskPageToGitHubApiPage } from '../../../../../../shared/work-items/work-item-pagination'
import {
  materializeTaskPageItemList,
  overlayPendingOnTaskPagePages,
  reapplyPendingTaskPageGitHubMutationsToCache
} from '@/components/task-page/github/mutations/task-page-github-work-item-mutation-pages'
import { clearTaskPageGitHubAuthorityThroughGeneration } from '@/components/task-page/github/refresh/task-page-github-work-item-authority-refresh'
import { getOrCreateQuietRevalidateState } from '@/store/github/task-records/task-page-github-work-item-quiet-state'
import {
  deriveTaskPageGitHubWorkItemsFetchOptions,
  shouldReplaceTaskPageItemsAfterRefresh,
  shouldResetTaskPagePaginationAfterLandingRefresh,
  reconcileTaskPagePagesAfterLandingRefresh
} from '@/components/task-page/task-page-cache-selectors'
import { translate } from '@/i18n/i18n'
import {
  classifyGitHubNumberedPage,
  showGitHubNumberedPageFailure,
  updateGitHubIncompletePages
} from '../listing/task-page-github-numbered-result'
import { taskPageGitHubLandingRequestKey } from '../listing/use-task-page-github-list-pending'
import { spendGitHubLandingEntry, taskPageGitHubLandingWake } from './task-page-github-landing-wake'
import type { TaskPageGitHubLandingRefreshGroups } from './use-task-page-github-landing-refresh'

function readGitHubLandingTargetPage(
  githubPages: TaskPageGitHubLandingRefreshGroups['githubPages'],
  targetPage: number,
  contextChanged: boolean
) {
  const liveTargetItems = contextChanged ? null : githubPages.pagesRef.current[targetPage]
  const liveTargetIsIncomplete =
    liveTargetItems != null && githubPages.incompletePages.has(targetPage)
  const cachedTargetPage = liveTargetItems
    ? {
        items: liveTargetItems,
        cachedAt: Date.now()
      }
    : taskPageGitHubResumeCache.read(githubPages.githubResumeContextKey, targetPage)
  const cachedTargetIsFresh =
    !liveTargetIsIncomplete &&
    cachedTargetPage !== null &&
    Date.now() - cachedTargetPage.cachedAt < TASK_PAGE_GITHUB_RESUME_FRESH_MS
  return { cachedTargetPage, cachedTargetIsFresh, liveTargetIsIncomplete }
}

export function runTaskPageGitHubLandingRefresh(groups: TaskPageGitHubLandingRefreshGroups) {
  const { githubLoad, githubPages } = groups
  const { workItemsInvalidationNonce } = groups.repoCatalog
  const { selectedRepos } = groups.repoScope
  const { taskSource } = groups.sourceState
  const { unreachableTaskSourceHostIds, recheckUnreachableTaskSourceHosts } = groups.sourceHosts
  const { githubMode } = groups.githubModeState
  const { appliedTaskSearch } = groups.githubSearch
  const { pendingGithubScrollRestoreRef } = groups.githubScroll
  const { retryingSourceKeys, setRetryingSourceKeys } = groups.githubSources
  const { githubWorkItemMutationQueryKey } = groups.githubMutations
  const {
    fetchWorkItemsAcrossRepos,
    getCachedWorkItems,
    fetchWorkItemsNextPage,
    countWorkItemsAcrossRepos
  } = appStoreActions
  if (!groups.resumeState.taskResumeApplied) {
    return
  }
  // Every pass spends an entry into GitHub, so a later flap back is no user act.
  const openedSource = spendGitHubLandingEntry(groups.listOptions.visibleTaskProviders)
  // Clear retry keys on early returns because no promise handler will run to release Retry.
  // An empty selection is unreachable (the multi-combobox forbids it) but still settles here.
  if (taskSource !== 'github' || githubMode !== 'items' || selectedRepos.length === 0) {
    // Coming back to the list is opening it again.
    githubLoad.settledLandingIntentRef.current = null
    setRetryingSourceKeys(new Set())
    githubLoad.setTasksRefreshing(false)
    githubLoad.setTasksFiltering(false)
    githubLoad.setGithubListRevalidating(false)
    return
  }

  // Why: strip repo:owner/name qualifiers before fan-out — cross-repo they'd pin every fetch to one repo. See stripRepoQualifiers.
  const q = stripRepoQualifiers(appliedTaskSearch.trim())
  let cancelled = false
  const contextChanged =
    githubPages.githubResumeContextRef.current !== githubPages.githubResumeContextKey
  githubPages.githubResumeContextRef.current = githubPages.githubResumeContextKey
  const savedPosition = !githubPages.githubResumeConsumedRef.current
    ? useAppStore.getState().taskListPosition
    : undefined
  githubPages.githubResumeConsumedRef.current = true
  const savedPositionMatches = savedPosition?.contextKey === githubPages.githubResumeContextKey
  const targetPage = savedPositionMatches
    ? savedPosition.page
    : contextChanged
      ? 0
      : githubPages.currentPageRef.current
  const { cachedTargetPage, cachedTargetIsFresh, liveTargetIsIncomplete } =
    readGitHubLandingTargetPage(githubPages, targetPage, contextChanged)
  if (savedPositionMatches) {
    pendingGithubScrollRestoreRef.current = savedPosition.scrollTop
  } else if (contextChanged) {
    pendingGithubScrollRestoreRef.current = 0
  }

  // Why: paint cached rows synchronously before the fan-out so a selection change doesn't leave the prior rows on screen for a frame.
  const preMerged: GitHubWorkItem[] = []
  let anyUncached = false
  let anyRepoCached = false
  for (const r of selectedRepos) {
    const cached = getCachedWorkItems(
      r.id,
      githubPages.githubPerRepoPageLimit,
      q,
      r.path,
      getTaskPageRepoSourceContext(r, 'github')
    )
    if (cached === null) {
      anyUncached = true
    } else {
      anyRepoCached = true
      preMerged.push(...cached)
    }
  }
  const forceRefresh = githubLoad.taskRefreshNonce !== githubLoad.lastFetchedNonceRef.current
  githubLoad.lastFetchedNonceRef.current = githubLoad.taskRefreshNonce
  // Why: treat a preference-flip nonce bump as a forced refresh so it bypasses the dedupe map and can't reuse pre-flip data.
  const preferenceInvalidated =
    workItemsInvalidationNonce !== githubLoad.lastFetchedInvalidationNonceRef.current
  githubLoad.lastFetchedInvalidationNonceRef.current = workItemsInvalidationNonce
  const forcedFetch = (forceRefresh && githubLoad.taskRefreshNonce > 0) || preferenceInvalidated

  // Keep the visible first page through a forced refresh, including while reloading page N.
  const previousFirstPage = contextChanged ? null : githubPages.pagesRef.current[0]
  const retainFirstPage =
    forcedFetch &&
    previousFirstPage != null &&
    (previousFirstPage.length > 0 || githubLoad.settledLandingIntentRef.current !== null)
  const page0Raw = retainFirstPage
    ? previousFirstPage
    : limitWorkItems(
        sortWorkItemsByRecency(preMerged, (item) => item),
        githubPages.githubPageSize
      )
  // Why: pre-paint must still overlay in-flight mutations.
  const landingPages: (GitHubWorkItem[] | null)[] = Array.from(
    {
      length: targetPage + 1
    },
    () => null
  )
  landingPages[0] = materializeTaskPageItemList({
    networkItems: page0Raw,
    previousItems: githubPages.pagesRef.current.flatMap((page) => page ?? []),
    queryKey: githubWorkItemMutationQueryKey
  })
  if (targetPage > 0 && cachedTargetPage) {
    landingPages[targetPage] = overlayPendingOnTaskPagePages([cachedTargetPage.items])[0] ?? []
  }
  githubPages.pagesRef.current = landingPages
  githubPages.currentPageRef.current = targetPage
  // First-page pre-paint may combine incomplete or stale per-repo cache entries.
  githubPages.setPages(landingPages, new Set(liveTargetIsIncomplete ? [0, targetPage] : [0]))
  githubPages.setCurrentPage(targetPage)
  if (contextChanged) {
    githubPages.setCountedTotalPages(null)
    githubPages.countedTotalPagesRef.current = null
  }
  githubPages.setProvenPageLimit(null)
  githubLoad.setTasksError(null)
  githubLoad.setFailedCount(0) // reset so a prior failure banner doesn't linger
  githubLoad.setGithubUnavailable(false)
  const landingNeedsNetwork =
    targetPage > 0 ? cachedTargetPage === null : !retainFirstPage && anyUncached
  githubLoad.setTasksLoading(landingNeedsNetwork)
  if (!landingNeedsNetwork) {
    // Why: the rows just painted were cached for this exact query, so they cannot read as the old filter's result.
    // They may be stale or partial (a repo whose last answer carried a source error); the landing fetch below
    // still runs (forced after a click, a probe or cache read after typed search) and replaces them in place.
    githubLoad.setTasksFiltering(false)
  }
  githubLoad.setLandingRequestKey(
    taskPageGitHubLandingRequestKey({
      selectedReposKey: githubLoad.selectedReposKey,
      appliedTaskSearch,
      taskRefreshNonce: githubLoad.taskRefreshNonce,
      workItemsInvalidationNonce
    })
  )

  // A Refresh or Retry, or opening or searching a one-repo list, may start that repo's stopped WSL
  // distro; a multi-repo fan-out or a re-run from background state may not.
  const userRefresh = forceRefresh && githubLoad.taskRefreshNonce > 0
  const { intent, wake } = taskPageGitHubLandingWake(
    { selectedRepos, settledLandingIntentRef: githubLoad.settledLandingIntentRef },
    q,
    userRefresh,
    openedSource
  )
  if (forcedFetch) {
    githubLoad.hardRefreshEpochRef.current += 1
  }
  const forcedFetchAuthorityGeneration = forcedFetch
    ? getOrCreateQuietRevalidateState(githubWorkItemMutationQueryKey).dirtyGeneration
    : null
  const repoArgs = getTaskPageGitHubRepoArgs(selectedRepos, unreachableTaskSourceHostIds)
  recheckUnreachableTaskSourceHosts(userRefresh ? { force: true } : undefined)
  const landingRefreshKey = `${repoArgs.map((r) => `${r.repoId}:${r.path}`).join('|')}::${q}`
  const shouldProbeOnLanding =
    !forcedFetch &&
    !cachedTargetIsFresh &&
    anyRepoCached &&
    !githubLoad.landingGitHubRefreshKeysRef.current.has(landingRefreshKey)
  if (shouldProbeOnLanding) {
    githubLoad.landingGitHubRefreshKeysRef.current = new Set([
      ...githubLoad.landingGitHubRefreshKeysRef.current,
      landingRefreshKey
    ])
  }
  // Why: manual refresh keeps cached rows (tasksLoading stays false), so track forced fetch separately for the toolbar spinner.
  githubLoad.setTasksRefreshing(forcedFetch)
  if (targetPage > 0 && (!cachedTargetIsFresh || forcedFetch)) {
    const requestGeneration = githubPages.paginationGenerationRef.current
    if (!cachedTargetPage) {
      githubPages.setPaginationLoading(true)
      githubPages.setLoadingTargetPage(targetPage)
    }
    void fetchWorkItemsNextPage(
      repoArgs,
      githubPages.githubPerRepoPageLimit,
      githubPages.githubPageSize,
      q,
      taskPageToGitHubApiPage(targetPage),
      wake
    )
      .then((result) => {
        if (!result) {
          return
        }
        if (cancelled || githubPages.paginationGenerationRef.current !== requestGeneration) {
          return
        }
        const outcome = classifyGitHubNumberedPage(result, targetPage)
        if (outcome === 'load-failed') {
          showGitHubNumberedPageFailure(targetPage)
          if (cachedTargetPage) {
            return
          }
        }
        if (outcome !== 'loaded' && outcome !== 'partial') {
          if (githubPages.currentPageRef.current !== targetPage) {
            return
          }
          pendingGithubScrollRestoreRef.current = 0
          githubPages.currentPageRef.current = 0
          githubPages.setCurrentPage(0)
          const next = [githubPages.pagesRef.current[0] ?? []]
          githubPages.pagesRef.current = next
          githubPages.setPages(next, (previous) => new Set(previous.has(0) ? [0] : []))
          return
        }
        const restoredItems = overlayPendingOnTaskPagePages([result.items])[0] ?? []
        if (outcome === 'loaded') {
          taskPageGitHubResumeCache.write(
            githubPages.githubResumeContextKey,
            targetPage,
            restoredItems,
            undefined,
            selectedRepos.map((repo) =>
              useAppStore.getState().githubSourceCollections.context(repo)
            )
          )
        }
        const next = [...githubPages.pagesRef.current]
        while (next.length <= targetPage) {
          next.push(null)
        }
        next[targetPage] = restoredItems
        githubPages.pagesRef.current = next
        githubPages.setPages(next, (previous) =>
          updateGitHubIncompletePages(previous, targetPage, outcome === 'partial')
        )
      })
      .catch((error) => {
        console.error('Failed to restore GitHub task page:', error)
      })
      .finally(() => {
        if (!cancelled && githubPages.paginationGenerationRef.current === requestGeneration) {
          githubPages.setPaginationLoading(false)
          githubPages.setLoadingTargetPage(null)
          githubLoad.setTasksLoading(false)
        }
      })
  }

  // Why: snapshot retrying keys at dispatch so an earlier settling effect doesn't wipe a newer retry's pending source.
  const dispatchedRetrySourceKeys = retryingSourceKeys
  // Why: clear only the dispatch-time snapshot keys so an overlapping retry's newer source isn't wiped.
  const releaseDispatchedRetryKeys = () =>
    setRetryingSourceKeys((prev) => {
      if (dispatchedRetrySourceKeys.size === 0) {
        return prev
      }
      const next = new Set(prev)
      for (const key of dispatchedRetrySourceKeys) {
        next.delete(key)
      }
      return next
    })
  let receivedPartialRows = false
  githubLoad.setGithubListRevalidating(true)
  void fetchWorkItemsAcrossRepos(
    repoArgs,
    githubPages.githubPerRepoPageLimit,
    githubPages.githubPageSize,
    q,
    {
      ...deriveTaskPageGitHubWorkItemsFetchOptions(forcedFetch, shouldProbeOnLanding),
      ...wake,
      onPartial: () => {
        receivedPartialRows = true
      }
    }
  )
    .then((result) => {
      releaseDispatchedRetryKeys()
      if (cancelled) {
        return
      }
      githubLoad.settledLandingIntentRef.current = intent
      if (!result) {
        githubLoad.setTasksLoading(false)
        githubLoad.setTasksRefreshing(false)
        githubLoad.setTasksFiltering(false)
        githubLoad.setGithubListRevalidating(false)
        return
      }
      const {
        items,
        failedCount: failed,
        githubUnavailable: unavailable,
        requestFailureCount = 0
      } = result
      const incomplete = receivedPartialRows || failed > 0 || requestFailureCount > 0 || unavailable
      // Hard refresh releases confirmed authority for non-pending fields; quiet refresh must retain it.
      if (forcedFetchAuthorityGeneration !== null && !incomplete) {
        clearTaskPageGitHubAuthorityThroughGeneration(
          githubWorkItemMutationQueryKey,
          forcedFetchAuthorityGeneration
        )
      }
      // Why: best-effort cache re-apply after wholesale list replace.
      const sourceContextByRepoId = new Map(
        repoArgs.map((r) => [r.repoId, r.sourceContext] as const)
      )
      reapplyPendingTaskPageGitHubMutationsToCache({
        items,
        patchWorkItem: useAppStore.getState().patchWorkItem,
        sourceContextByRepoId
      })
      const markFirstPage = (previous: ReadonlySet<number>) =>
        updateGitHubIncompletePages(previous, 0, incomplete)
      if (!retainFirstPage || !incomplete || items.length > 0) {
        if (targetPage > 0) {
          const next = [...githubPages.pagesRef.current]
          next[0] = materializeTaskPageItemList({
            networkItems: items,
            previousItems: next.flatMap((page) => page ?? []),
            queryKey: githubWorkItemMutationQueryKey
          })
          githubPages.pagesRef.current = next
          githubPages.setPages(next, markFirstPage)
        } else if (shouldProbeOnLanding) {
          const replaceFirstPage = shouldReplaceTaskPageItemsAfterRefresh(page0Raw, items)
          const resetPagination = shouldResetTaskPagePaginationAfterLandingRefresh(page0Raw, items)
          githubPages.setPages(
            (current) =>
              reconcileTaskPagePagesAfterLandingRefresh(current, items).map((page) =>
                page ? (overlayPendingOnTaskPagePages([page])[0] ?? []) : null
              ),
            markFirstPage
          )
          if (replaceFirstPage || resetPagination) {
            githubPages.currentPageRef.current = 0
            githubPages.setCurrentPage(0)
          }
        } else {
          githubPages.setPages(
            (previous) => [
              materializeTaskPageItemList({
                networkItems: items,
                previousItems: previous.flatMap((page) => page ?? []),
                queryKey: githubWorkItemMutationQueryKey
              })
            ],
            new Set(incomplete ? [0] : [])
          )
          githubPages.currentPageRef.current = 0
          githubPages.setCurrentPage(0)
        }
      }
      githubLoad.setFailedCount(retainFirstPage ? Math.max(failed, requestFailureCount) : failed)
      githubLoad.setGithubUnavailable(unavailable)
      if (targetPage === 0 || cachedTargetPage) {
        githubLoad.setTasksLoading(false)
      }
      githubLoad.setTasksRefreshing(false)
      githubLoad.setTasksFiltering(false)
      githubLoad.setGithubListRevalidating(false)
    })
    .catch((err) => {
      // Why: fetchWorkItemsAcrossRepos swallows per-repo failures, so a reject here is IPC/programmer error — surface it.
      releaseDispatchedRetryKeys()
      if (cancelled) {
        return
      }
      githubLoad.settledLandingIntentRef.current = intent
      githubLoad.setTasksError(
        err instanceof Error
          ? err.message
          : translate(
              'auto.components.TaskPage.loadGitHubWorkFailed',
              'Failed to load GitHub work.'
            )
      )
      githubLoad.setFailedCount(0) // the per-repo banner would be misleading next to tasksError
      githubLoad.setGithubUnavailable(false)
      if (targetPage === 0 || cachedTargetPage) {
        githubLoad.setTasksLoading(false)
      }
      githubLoad.setTasksRefreshing(false)
      githubLoad.setTasksFiltering(false)
      githubLoad.setGithubListRevalidating(false)
    })

  // Why: fire-and-forget count query alongside the items fetch; the search API is cached 120s server-side so it adds little cost.
  void countWorkItemsAcrossRepos(repoArgs, q, githubPages.githubPerRepoPageLimit, wake).then(
    (result) => {
      if (!cancelled && result) {
        const countedPages = result.totalPages
        // Keep proven window limits separate so late real counts replace speculation without resurrecting unreachable pages.
        githubPages.countedTotalPagesRef.current = countedPages
        githubPages.setCountedTotalPages(null)
      }
    }
  )
  return () => {
    cancelled = true
  }
}
