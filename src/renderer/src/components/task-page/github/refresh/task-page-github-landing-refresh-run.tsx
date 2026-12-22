import type { TaskPageGitHubLandingRefreshModel } from './task-page-github-landing-refresh-model'
import { stripRepoQualifiers } from '../../../../../../shared/work-items/task-query'
import { useAppStore } from '@/store/index'
import {
  taskPageGitHubResumeCache,
  TASK_PAGE_GITHUB_RESUME_FRESH_MS
} from '@/components/task-page/github/cache/task-page-github-resume-cache'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import { getTaskPageRepoSourceContext } from '../../../../lib/work-items/task-repo-source-context'
import { getTaskPageGitHubRepoArgs } from '@/components/task-page/task-page-source-context'
import { sortWorkItemsByRecency } from '../../../../../../shared/work-items/work-item-order'
import { taskPageToGitHubApiPage } from '../../../../../../shared/work-items/work-item-pagination'
import {
  materializeTaskPageItemList,
  overlayPendingOnTaskPagePages,
  reapplyPendingTaskPageGitHubMutationsToCache
} from '@/components/task-page/github/mutations/task-page-github-work-item-mutation-pages'
import { clearTaskPageGitHubAuthorityThroughGeneration } from '@/components/task-page/github/refresh/task-page-github-work-item-authority-refresh'
import { getOrCreateQuietRevalidateState } from '@/components/task-page/github/refresh/task-page-github-work-item-quiet-state'
import { resolveEmptyPageOutcome } from '../../../../../../shared/work-items/work-item-empty-page'
import {
  deriveTaskPageGitHubWorkItemsFetchOptions,
  shouldReplaceTaskPageItemsAfterRefresh,
  shouldResetTaskPagePaginationAfterLandingRefresh,
  reconcileTaskPagePagesAfterLandingRefresh
} from '@/components/task-page/task-page-cache-selectors'
import { translate } from '@/i18n/i18n'
import { taskPageGitHubLandingRequestKey } from '../listing/use-task-page-github-list-pending'
import { spendGitHubLandingEntry, taskPageGitHubLandingWake } from './task-page-github-landing-wake'
export function runTaskPageGitHubLandingRefresh(model: TaskPageGitHubLandingRefreshModel) {
  const {
    fetchWorkItemsAcrossRepos,
    getCachedWorkItems,
    workItemsInvalidationNonce,
    selectedRepos,
    taskSource,
    githubMode,
    appliedTaskSearch,
    setTasksLoading,
    setTasksRefreshing,
    setTasksFiltering,
    setGithubListRevalidating,
    setTasksError,
    setFailedCount,
    setGithubUnavailable,
    taskRefreshNonce,
    lastFetchedNonceRef,
    lastFetchedInvalidationNonceRef,
    paginationGenerationRef,
    landingGitHubRefreshKeysRef,
    githubPerRepoPageLimit,
    githubPageSize,
    githubResumeContextKey,
    setPages,
    setCurrentPage,
    pagesRef,
    currentPageRef,
    githubResumeConsumedRef,
    githubResumeContextRef,
    pendingGithubScrollRestoreRef,
    setPaginationLoading,
    setLoadingTargetPage,
    setCountedTotalPages,
    setProvenPageLimit,
    countedTotalPagesRef,
    hardRefreshEpochRef,
    fetchWorkItemsNextPage,
    countWorkItemsAcrossRepos,
    retryingSourceKeys,
    setRetryingSourceKeys,
    githubWorkItemMutationQueryKey,
    unreachableTaskSourceHostIds,
    recheckUnreachableTaskSourceHosts
  } = model
  if (!model.taskResumeApplied) {
    return
  }
  // Every pass spends an entry into GitHub, so a later flap back is no user act (E9).
  const openedSource = spendGitHubLandingEntry(model.visibleTaskProviders)
  // Clear retry keys on early returns because no promise handler will run to release Retry.
  // An empty selection is unreachable (the multi-combobox forbids it) but still settles here.
  if (taskSource !== 'github' || githubMode !== 'items' || selectedRepos.length === 0) {
    // Coming back to the list is opening it again.
    model.settledLandingIntentRef.current = null
    setRetryingSourceKeys(new Set())
    setTasksRefreshing(false)
    setTasksFiltering(false)
    setGithubListRevalidating(false)
    return
  }

  // Why: strip repo:owner/name qualifiers before fan-out — cross-repo they'd pin every fetch to one repo. See stripRepoQualifiers.
  const q = stripRepoQualifiers(appliedTaskSearch.trim())
  let cancelled = false
  const contextChanged = githubResumeContextRef.current !== githubResumeContextKey
  githubResumeContextRef.current = githubResumeContextKey
  const savedPosition = !githubResumeConsumedRef.current
    ? useAppStore.getState().taskListPosition
    : undefined
  githubResumeConsumedRef.current = true
  const savedPositionMatches = savedPosition?.contextKey === githubResumeContextKey
  const targetPage = savedPositionMatches
    ? savedPosition.page
    : contextChanged
      ? 0
      : currentPageRef.current
  const liveTargetItems = contextChanged ? null : pagesRef.current[targetPage]
  const cachedTargetPage = liveTargetItems
    ? {
        items: liveTargetItems,
        cachedAt: Date.now()
      }
    : taskPageGitHubResumeCache.read(githubResumeContextKey, targetPage)
  const cachedTargetIsFresh =
    cachedTargetPage !== null &&
    Date.now() - cachedTargetPage.cachedAt < TASK_PAGE_GITHUB_RESUME_FRESH_MS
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
      githubPerRepoPageLimit,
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
  // Why: page-one metadata and the restored numbered page have independent lifecycles.
  const page0Raw =
    preMerged.length > 0
      ? sortWorkItemsByRecency(preMerged, (item) => item).slice(0, githubPageSize)
      : []
  // Why: pre-paint must still overlay in-flight mutations (K4/K18).
  const landingPages: (GitHubWorkItem[] | null)[] = Array.from(
    {
      length: targetPage + 1
    },
    () => null
  )
  landingPages[0] = materializeTaskPageItemList({
    networkItems: page0Raw,
    previousItems: pagesRef.current.flatMap((page) => page ?? []),
    queryKey: githubWorkItemMutationQueryKey
  })
  if (targetPage > 0 && cachedTargetPage) {
    landingPages[targetPage] = overlayPendingOnTaskPagePages([cachedTargetPage.items])[0] ?? []
  }
  pagesRef.current = landingPages
  currentPageRef.current = targetPage
  setPages(landingPages)
  setCurrentPage(targetPage)
  if (contextChanged) {
    setCountedTotalPages(null)
    countedTotalPagesRef.current = null
  }
  setProvenPageLimit(null)
  setTasksError(null)
  setFailedCount(0) // reset so a prior failure banner doesn't linger
  setGithubUnavailable(false)
  const landingNeedsNetwork = targetPage > 0 ? cachedTargetPage === null : anyUncached
  setTasksLoading(landingNeedsNetwork)
  if (!landingNeedsNetwork) {
    // Why: the rows just painted were cached for this exact query, so they cannot read as the old filter's result.
    // They may be stale or partial (a repo whose last answer carried a source error); the landing fetch below
    // still runs (forced after a click, a probe or cache read after typed search) and replaces them in place.
    setTasksFiltering(false)
  }
  model.setLandingRequestKey(taskPageGitHubLandingRequestKey(model))

  const forceRefresh = taskRefreshNonce !== lastFetchedNonceRef.current
  lastFetchedNonceRef.current = taskRefreshNonce
  // Why: treat a preference-flip nonce bump as a forced refresh so it bypasses the dedupe map and can't reuse pre-flip data.
  const preferenceInvalidated =
    workItemsInvalidationNonce !== lastFetchedInvalidationNonceRef.current
  lastFetchedInvalidationNonceRef.current = workItemsInvalidationNonce
  const forcedFetch = (forceRefresh && taskRefreshNonce > 0) || preferenceInvalidated
  // A Refresh or Retry, or opening or searching a one-repo list, may start that repo's stopped WSL
  // distro; a multi-repo fan-out or a re-run from background state may not (E9).
  const userRefresh = forceRefresh && taskRefreshNonce > 0
  const { intent, wake } = taskPageGitHubLandingWake(model, q, userRefresh, openedSource)
  if (forcedFetch) {
    hardRefreshEpochRef.current += 1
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
    !landingGitHubRefreshKeysRef.current.has(landingRefreshKey)
  if (shouldProbeOnLanding) {
    landingGitHubRefreshKeysRef.current = new Set([
      ...landingGitHubRefreshKeysRef.current,
      landingRefreshKey
    ])
  }
  // Why: manual refresh keeps cached rows (tasksLoading stays false), so track forced fetch separately for the toolbar spinner.
  setTasksRefreshing(forcedFetch)
  if (targetPage > 0 && (!cachedTargetIsFresh || forcedFetch)) {
    const requestGeneration = paginationGenerationRef.current
    if (!cachedTargetPage) {
      setPaginationLoading(true)
      setLoadingTargetPage(targetPage)
    }
    void fetchWorkItemsNextPage(
      repoArgs,
      githubPerRepoPageLimit,
      githubPageSize,
      q,
      taskPageToGitHubApiPage(targetPage),
      wake
    )
      .then((result) => {
        if (!result) {
          return
        }
        const { items, failedCount, errorTypes } = result
        if (cancelled || paginationGenerationRef.current !== requestGeneration) {
          return
        }
        if (items.length === 0) {
          const { reason } = resolveEmptyPageOutcome({
            target: targetPage,
            failedCount,
            errorTypes,
            countedTotalPages: null
          })
          if (reason === 'load-failed' && cachedTargetPage) {
            return
          }
          pendingGithubScrollRestoreRef.current = 0
          currentPageRef.current = 0
          setCurrentPage(0)
          const next = [pagesRef.current[0] ?? []]
          pagesRef.current = next
          setPages(next)
          return
        }
        const restoredItems = overlayPendingOnTaskPagePages([items])[0] ?? []
        taskPageGitHubResumeCache.write(
          githubResumeContextKey,
          targetPage,
          restoredItems,
          undefined,
          selectedRepos.map((repo) => useAppStore.getState().githubSourceCollections.context(repo))
        )
        const next = [...pagesRef.current]
        while (next.length <= targetPage) {
          next.push(null)
        }
        next[targetPage] = restoredItems
        pagesRef.current = next
        setPages(next)
      })
      .catch((error) => {
        console.error('Failed to restore GitHub task page:', error)
      })
      .finally(() => {
        if (!cancelled && paginationGenerationRef.current === requestGeneration) {
          setPaginationLoading(false)
          setLoadingTargetPage(null)
          setTasksLoading(false)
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
  setGithubListRevalidating(true)
  void fetchWorkItemsAcrossRepos(repoArgs, githubPerRepoPageLimit, githubPageSize, q, {
    ...deriveTaskPageGitHubWorkItemsFetchOptions(forcedFetch, shouldProbeOnLanding),
    ...wake,
    ...(forcedFetch
      ? {
          requireComplete: true
        }
      : {})
  })
    .then((result) => {
      releaseDispatchedRetryKeys()
      if (cancelled) {
        return
      }
      model.settledLandingIntentRef.current = intent
      if (!result) {
        setTasksLoading(false)
        setTasksRefreshing(false)
        setTasksFiltering(false)
        setGithubListRevalidating(false)
        return
      }
      const {
        items,
        failedCount: failed,
        githubUnavailable: unavailable,
        requestFailureCount = 0
      } = result
      // Hard refresh releases confirmed authority for non-pending fields; quiet refresh must retain it.
      if (
        forcedFetchAuthorityGeneration !== null &&
        failed === 0 &&
        requestFailureCount === 0 &&
        !unavailable
      ) {
        clearTaskPageGitHubAuthorityThroughGeneration(
          githubWorkItemMutationQueryKey,
          forcedFetchAuthorityGeneration
        )
      }
      // Why: best-effort cache re-apply after wholesale list replace (K4).
      const sourceContextByRepoId = new Map(
        repoArgs.map((r) => [r.repoId, r.sourceContext] as const)
      )
      reapplyPendingTaskPageGitHubMutationsToCache({
        items,
        patchWorkItem: useAppStore.getState().patchWorkItem,
        sourceContextByRepoId
      })
      if (targetPage > 0) {
        const next = [...pagesRef.current]
        next[0] = materializeTaskPageItemList({
          networkItems: items,
          previousItems: next.flatMap((page) => page ?? []),
          queryKey: githubWorkItemMutationQueryKey
        })
        pagesRef.current = next
        setPages(next)
      } else if (shouldProbeOnLanding) {
        const replaceFirstPage = shouldReplaceTaskPageItemsAfterRefresh(page0Raw, items)
        const resetPagination = shouldResetTaskPagePaginationAfterLandingRefresh(page0Raw, items)
        setPages((current) =>
          reconcileTaskPagePagesAfterLandingRefresh(current, items).map((page) =>
            page ? (overlayPendingOnTaskPagePages([page])[0] ?? []) : null
          )
        )
        if (replaceFirstPage || resetPagination) {
          currentPageRef.current = 0
          setCurrentPage(0)
        }
      } else {
        setPages((previous) => [
          materializeTaskPageItemList({
            networkItems: items,
            previousItems: previous.flatMap((page) => page ?? []),
            queryKey: githubWorkItemMutationQueryKey
          })
        ])
        currentPageRef.current = 0
        setCurrentPage(0)
      }
      setFailedCount(failed)
      setGithubUnavailable(unavailable)
      if (targetPage === 0 || cachedTargetPage) {
        setTasksLoading(false)
      }
      setTasksRefreshing(false)
      setTasksFiltering(false)
      setGithubListRevalidating(false)
    })
    .catch((err) => {
      // Why: fetchWorkItemsAcrossRepos swallows per-repo failures, so a reject here is IPC/programmer error — surface it.
      releaseDispatchedRetryKeys()
      if (cancelled) {
        return
      }
      model.settledLandingIntentRef.current = intent
      setTasksError(
        err instanceof Error
          ? err.message
          : translate(
              'auto.components.TaskPage.loadGitHubWorkFailed',
              'Failed to load GitHub work.'
            )
      )
      setFailedCount(0) // the per-repo banner would be misleading next to tasksError
      setGithubUnavailable(false)
      if (targetPage === 0 || cachedTargetPage) {
        setTasksLoading(false)
      }
      setTasksRefreshing(false)
      setTasksFiltering(false)
      setGithubListRevalidating(false)
    })

  // Why: fire-and-forget count query alongside the items fetch; the search API is cached 120s server-side so it adds little cost.
  void countWorkItemsAcrossRepos(repoArgs, q, githubPerRepoPageLimit, wake).then((result) => {
    if (!cancelled && result) {
      const countedPages = result.totalPages
      // Keep proven window limits separate so late real counts replace speculation without resurrecting unreachable pages.
      countedTotalPagesRef.current = countedPages
      setCountedTotalPages(null)
    }
  })
  return () => {
    cancelled = true
  }
}
