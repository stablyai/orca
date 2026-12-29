import { projectPRCheckOwner } from '../../../../../shared/github/checks/complete-pr-check-owner'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useGitHubItemTargetContext } from './use-github-item-target-identity'
import { matchesGitHubWorkItemTarget } from '../../../../../shared/github/work-items/work-item-target'
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useGitHubTaskItems } from '@/lib/work-items/github/useGitHubTaskItems'
import { useGitHubTaskRefresh } from './use-github-task-refresh'
import { addressedGitHubIssueItem } from '@/lib/work-items/github/github-task-target'
import {
  normalizeItemDialogTab,
  type ItemDialogTab
} from '@/components/github/github-work-item-identity'
import type { PRComment } from '../../../../../shared/github/comments/comment-types'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails
} from '../../../../../shared/github/work-items/work-item-types'
import type { GitHubWorkItemDetailsArgs } from './github-item-dialog-types'
import {
  subscribeWorkItemDetailsCache,
  withWorkItemDetailsItem,
  workItemDetailsCache,
  optimisticWorkItemComments,
  settleWorkItemComment,
  EMPTY_VIEWED_PATHS
} from './work-item-details-cache'
import {
  loadOrdinaryWorkItemDetails,
  ensureWorkItemDetailsFetch,
  getAcceptedWorkItemDetails,
  resolveWorkItemDetailsError
} from './work-item-details-fetch-settle'
import { useTranslate } from '@/i18n/use-translate'
import { syncPRFileViewedState } from './pr-file-viewed-change'
import { useWorkItemDetailsReread } from './use-work-item-details-reread'

export function useGitHubWorkItemDetails({
  workItem,
  repoPath,
  effectiveRepoId,
  sourceContext,
  initialTab,
  projectOrigin,
  onReviewRequestsChange,
  onRefreshAccepted,
  wakeOnOpen = false,
  openAct
}: GitHubWorkItemDetailsArgs) {
  const t = useTranslate()
  const [tab, setTab] = useState<ItemDialogTab>(() => normalizeItemDialogTab(workItem, initialTab))

  const {
    binding,
    resource,
    detailsCacheKey,
    canUseDetailsRepoContext,
    operationTarget,
    expectedGhAccount,
    ...refresh
  } = useGitHubTaskRefresh({
    workItem,
    repoPath,
    effectiveRepoId,
    sourceContext,
    projectOrigin,
    onAccepted: onRefreshAccepted
  })

  // Why: reset during render so an item switch never paints the previous item's tab.
  const tabResetKey =
    workItem && effectiveRepoId && detailsCacheKey && canUseDetailsRepoContext
      ? `${detailsCacheKey}\0${initialTab ?? ''}`
      : null
  const [resolvedTabKey, setResolvedTabKey] = useState(tabResetKey)
  if (resolvedTabKey !== tabResetKey) {
    setResolvedTabKey(tabResetKey)
    if (workItem && tabResetKey) {
      setTab(normalizeItemDialogTab(workItem, initialTab))
    }
  }

  // Retain pre-fetch comments so the arriving detail payload cannot overwrite them.
  // Preserve optimistic comments on reopen because gh’s cache may still omit them.

  const cachedEntry = useSyncExternalStore(
    subscribeWorkItemDetailsCache,
    useCallback(
      () => (detailsCacheKey ? workItemDetailsCache.get(detailsCacheKey) : undefined),
      [detailsCacheKey]
    )
  )

  // Depend on stable cache-entry identity rather than a freshly built optimistic array.
  const rawDetails = useMemo<GitHubWorkItemDetails | null>(() => {
    return getAcceptedWorkItemDetails({
      cachedEntry,
      resource,
      workItem,
      opt: detailsCacheKey ? (optimisticWorkItemComments.get(detailsCacheKey) ?? []) : []
    })
  }, [cachedEntry, workItem, detailsCacheKey, resource])

  const cache = useAppStoreKey('githubTaskCache')
  // The opened row and the loaded item both show the current record's facts; main's item lacks the row's repo.
  const taskItems = useMemo(
    () =>
      workItem
        ? [
            workItem,
            ...(rawDetails
              ? [projectPRCheckOwner(rawDetails.item, { ...workItem, ...rawDetails.item })]
              : [])
          ]
        : [],
    [workItem, rawDetails]
  )
  const projectedItems = useGitHubTaskItems(taskItems)
  const projectedWorkItem = workItem ? (projectedItems[0] ?? workItem) : null
  const details = useMemo(
    () =>
      rawDetails && projectedItems[1] && projectedItems[1] !== taskItems[1]
        ? withWorkItemDetailsItem(rawDetails, projectedItems[1])
        : rawDetails,
    [rawDetails, projectedItems, taskItems]
  )

  const invalidOpenedItem =
    !!workItem && (!resource || !matchesGitHubWorkItemTarget(workItem, resource))
  const rejectedCache =
    !!cachedEntry?.details &&
    !!resource &&
    !matchesGitHubWorkItemTarget(cachedEntry.details.item, resource)
  const loading = !!cachedEntry?.pending && !details
  const invalidTarget = invalidOpenedItem || rejectedCache
  const error = resolveWorkItemDetailsError(invalidTarget, resource, details, cachedEntry, t)
  const detailsLoaded = Boolean(details)
  // Why: an uncached item's first commit precedes the effect below that marks its read pending.
  // Count a read that effect will start as pending, so empty copy never paints before a read confirms it.
  const detailsReadOwed =
    !!workItem &&
    !!effectiveRepoId &&
    !!detailsCacheKey &&
    canUseDetailsRepoContext &&
    !invalidOpenedItem &&
    (!binding || cache.current(binding)) &&
    (!cachedEntry || !!cachedEntry.rereadOwed)
  const detailsPending = !details && !error && (loading || detailsReadOwed)

  const { invalidateCurrentDetailsCache, claimOpenWake, claimRetryWake, retryStartingWsl } =
    useWorkItemDetailsReread({
      workItem,
      repoPath,
      effectiveRepoId,
      detailsCacheKey,
      wakeOnOpen,
      openAct
    })

  // Invalidation keeps shown details without changing fetch dependencies; a tick starts the one owed read.
  const [refetchTick, setRefetchTick] = useState(0)
  useEffect(() => {
    if (
      workItem &&
      detailsCacheKey &&
      (!cachedEntry || (cachedEntry.rereadOwed && !cachedEntry.pending))
    ) {
      setRefetchTick((n) => n + 1)
    }
  }, [workItem, detailsCacheKey, cachedEntry])

  useEffect(() => {
    // Spent before any guard, so a pass that reads nothing never leaves the act for a later mount.
    const openWake = claimOpenWake()
    if (!workItem || !effectiveRepoId || !detailsCacheKey || !canUseDetailsRepoContext) {
      return
    }
    if (invalidOpenedItem) {
      return
    }
    ensureWorkItemDetailsFetch(
      detailsCacheKey,
      () =>
        loadOrdinaryWorkItemDetails(
          {
            repoPath: repoPath ?? '',
            repoId: effectiveRepoId,
            sourceContext,
            ownerRepo: resource?.repository,
            target: operationTarget,
            expectedGhAccount,
            item: workItem,
            wakeWslDistro: claimRetryWake() || openWake
          },
          cache,
          binding
        ),
      { target: resource, isCurrent: () => !binding || cache.current(binding) }
    )
  }, [
    canUseDetailsRepoContext,
    repoPath,
    effectiveRepoId,
    sourceContext,
    workItem,
    detailsCacheKey,
    resource,
    operationTarget,
    expectedGhAccount,
    rejectedCache,
    invalidOpenedItem,
    refetchTick,
    binding,
    cache,
    claimOpenWake,
    claimRetryWake
  ])

  const addressedWorkItem = useMemo(
    () => (projectedWorkItem ? addressedGitHubIssueItem(projectedWorkItem, details?.item) : null),
    [projectedWorkItem, details?.item]
  )
  const displayWorkItem = useMemo<GitHubWorkItem | null>(() => {
    if (!workItem || !details?.item) {
      return projectedWorkItem
    }
    return projectPRCheckOwner(details.item, {
      ...projectedWorkItem,
      ...details.item,
      repoId: workItem.repoId,
      type: workItem.type,
      number: workItem.number,
      url: workItem.url,
      ...(resource?.type === 'pr' ? { prRepo: resource.repository } : {})
    })
  }, [details?.item, workItem, projectedWorkItem, resource])

  useEffect(() => {
    if (!workItem || details?.item.reviewRequests === undefined) {
      return
    }
    // Refresh list-side reviewer metadata from the fresher detail response.
    onReviewRequestsChange?.(
      { id: workItem.id, repoId: workItem.repoId },
      details.item.reviewRequests
    )
  }, [details?.item.reviewRequests, onReviewRequestsChange, workItem])

  const pendingViewedPaths = cachedEntry?.viewed?.paths ?? EMPTY_VIEWED_PATHS
  const appendOptimisticComment = useCallback(
    (comment: PRComment) => {
      useAppStore.getState().recordFeatureInteraction('github-tasks')
      if (detailsCacheKey) {
        settleWorkItemComment(detailsCacheKey, comment)
      }
    },
    [detailsCacheKey]
  )

  const targetContext = useGitHubItemTargetContext({
    refreshTask: refresh.canRefreshTask ? refresh.refreshTask : undefined,
    target: operationTarget,
    binding,
    detailsCacheKey,
    expectedGhAccount,
    resource,
    effectiveRepoId,
    sourceContext
  })

  const handlePRFileViewedChange = useCallback(
    async (path: string, viewed: boolean): Promise<boolean> => {
      return syncPRFileViewedState({
        canUseDetailsRepoContext,
        pullRequestId: details?.pullRequestId,
        workItem: displayWorkItem,
        effectiveRepoId,
        detailsCacheKey,
        repoPath,
        sourceContext,
        projectOrigin,
        expectedGhAccount,
        target: operationTarget,
        path,
        viewed
      })
    },
    [
      canUseDetailsRepoContext,
      details?.pullRequestId,
      detailsCacheKey,
      projectOrigin,
      operationTarget,
      expectedGhAccount,
      repoPath,
      sourceContext,
      displayWorkItem,
      effectiveRepoId
    ]
  )

  const isIssuePage = workItem?.type === 'issue'

  return {
    targetContext,
    ...refresh,
    tab,
    setTab,
    canUseDetailsRepoContext,
    detailsCacheKey,
    details,
    loading,
    error,
    issueTargetUnavailable:
      isIssuePage && !invalidTarget && !loading && cachedEntry?.errorCode === 'targetUnavailable',
    detailsLoaded,
    detailsPending,
    displayWorkItem,
    addressedWorkItem,
    appendOptimisticComment,
    invalidateCurrentDetailsCache,
    retryStartingWsl,
    handlePRFileViewedChange,
    pendingViewedPaths,
    isIssuePage
  }
}
