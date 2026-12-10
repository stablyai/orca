import {
  observeLinearIssueRead,
  type LinearIssueRead
} from '@/store/slices/linear/linear-issue-read-lifecycle'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import type { LinearCollectionResult } from '../../../../../../shared/linear/workspace-types'
import { taskProviderErrorText } from '@/lib/work-items/task-provider-error-copy'
import type { TaskPageGlobalEffectsModel } from '../../use-task-page-global-effects'
import { useEffect, useEffectEvent } from 'react'
import { isIntegrationCredentialDecryptionError } from '../../../../../../shared/secure-storage/integration-credential-errors'
import { saveLinearIssueView } from '../filters/linear-issue-view-storage'
import { serializeLinearIssueViewResumeState } from '../../../../../../shared/linear/issue-view-resume-state'
import { clampLinearIssueListLimit } from '../../../../../../shared/linear/issue-read-limits'
import {
  buildLinearIssueListReadArgs,
  type LinearIssueListFilterRead,
  shouldForceLinearIssueListRead,
  buildLinearIssueListRequestSignature
} from '@/components/task-page/linear/issues/task-page-linear-issue-request'
import { linearIssueAttributeFilterSignature } from '../../../../../../shared/linear/issue-attribute-filter'
import { linearIssueReadError } from '@/lib/work-items/linear/linear-read-error'
import {
  taskPageLinearIssuesHaveMore,
  reconcileTaskPageLinearIssuesAfterLandingRefresh
} from './task-page-linear-cache-selectors'
import { LINEAR_ITEM_LIMIT } from '../../task-page-source-context'
import { useTaskSearchDebouncedApply } from '../../use-task-search-debounced-apply'
export function useTaskPageLinearListEffects(model: TaskPageGlobalEffectsModel) {
  const {
    setTaskResumeState,
    searchLinearIssues,
    listLinearIssues,
    getCachedLinearIssues,
    linearConnected,
    selectedLinearWorkspaceId,
    taskSource,
    linearTaskSourceContext,
    linearSearchPersistReadyRef,
    linearViewPersistReadyRef,
    taskResumeApplied,
    linearMode,
    linearIssueResult: {
      read: consumeLinearRead,
      setLoading: finishLinearLoading,
      data: linearRows
    },
    linearIssueLimit,
    setLinearIssueLimit,
    setLinearIssuePage,
    setLinearIssueLoadingTargetPage,
    setLinearLoading,
    setLinearError,
    linearSearchInput,
    appliedLinearSearch,
    setAppliedLinearSearch,
    linearIssueFiltersByWorkspaceId,
    linearAttributeFilterWorkspaceId,
    linearAttributeFilter,
    linearAttributeFilterReadRef,
    linearViewMode,
    linearGroupBy,
    linearOrderBy,
    linearDisplayProperties,
    linearTeamPropertyTouched,
    linearRefreshNonce,
    selectedLinearProject,
    selectedLinearCustomView,
    lastLinearRequestRef,
    landingLinearRefreshKeysRef
  } = model
  const getLinearRows = useEffectEvent(() => linearRows)
  // Why: debounce the Linear search input so we don't fire a request per keystroke (matching GitHub search).
  useTaskSearchDebouncedApply(linearSearchInput, taskResumeApplied, setAppliedLinearSearch)
  useEffect(() => {
    if (!taskResumeApplied) {
      return
    }
    if (!linearSearchPersistReadyRef.current) {
      linearSearchPersistReadyRef.current = true
      return
    }
    setTaskResumeState({
      linearQuery: appliedLinearSearch.trim()
    })
  }, [appliedLinearSearch, setTaskResumeState, taskResumeApplied, linearSearchPersistReadyRef])
  useEffect(() => {
    if (!taskResumeApplied) {
      return
    }
    if (!linearViewPersistReadyRef.current) {
      linearViewPersistReadyRef.current = true
      return
    }
    saveLinearIssueView(
      serializeLinearIssueViewResumeState({
        viewMode: linearViewMode,
        groupBy: linearGroupBy,
        orderBy: linearOrderBy,
        displayProperties: linearDisplayProperties,
        teamPropertyTouched: linearTeamPropertyTouched,
        filtersByWorkspaceId: linearIssueFiltersByWorkspaceId
      })
    )
  }, [
    linearDisplayProperties,
    linearGroupBy,
    linearIssueFiltersByWorkspaceId,
    linearOrderBy,
    linearTeamPropertyTouched,
    linearViewMode,
    taskResumeApplied,
    linearViewPersistReadyRef
  ])
  useEffect(() => {
    setLinearIssueLimit(LINEAR_ITEM_LIMIT)
    setLinearIssuePage(0)
    setLinearIssueLoadingTargetPage(null)
  }, [
    appliedLinearSearch,
    linearMode,
    selectedLinearCustomView?.id,
    selectedLinearProject?.id,
    selectedLinearWorkspaceId,
    taskSource,
    setLinearIssueLimit,
    setLinearIssueLoadingTargetPage,
    setLinearIssuePage
  ])

  useEffect(() => {
    if (!taskResumeApplied) {
      return
    }
    if (taskSource !== 'linear') {
      return
    }
    if (linearMode !== 'issues') {
      return
    }
    if (!linearConnected) {
      return
    }
    const retainedLinearRows = getLinearRows()
    let cancelled = false
    // Why: keep an unreadable-login error up during the re-read so the Reconnect card doesn't flash.
    setLinearError((current) =>
      current && isIntegrationCredentialDecryptionError(current) ? current : null
    )
    const trimmed = appliedLinearSearch.trim()
    const effectiveLinearIssueLimit = clampLinearIssueListLimit(linearIssueLimit)
    const searchActive = trimmed.length > 0
    const listReadArgs = buildLinearIssueListReadArgs({
      filter: 'all',
      limit: effectiveLinearIssueLimit,
      attributeFilter: linearAttributeFilter,
      searchActive,
      allowAttributeFilter: selectedLinearWorkspaceId !== 'all'
    })
    const readArgs = searchActive
      ? ({
          kind: 'search',
          query: trimmed,
          limit: LINEAR_ITEM_LIMIT
        } as const)
      : listReadArgs
    const cachedResult = getCachedLinearIssues(readArgs, {
      sourceContext: linearTaskSourceContext,
      workspaceId: selectedLinearWorkspaceId
    })
    const nextFilterRead: LinearIssueListFilterRead = {
      workspaceId: linearAttributeFilterWorkspaceId,
      signature: linearIssueAttributeFilterSignature(linearAttributeFilter)
    }
    const previousFilterRead = linearAttributeFilterReadRef.current
    linearAttributeFilterReadRef.current = nextFilterRead
    const filterForce = shouldForceLinearIssueListRead({
      previousFilterRead,
      nextFilterRead,
      refreshForced: false
    })
    const requestSignature = buildLinearIssueListRequestSignature({
      sourceContext: linearTaskSourceContext,
      workspaceId: selectedLinearWorkspaceId,
      filter: 'all',
      limit: effectiveLinearIssueLimit,
      attributeFilter: linearAttributeFilter,
      searchQuery: searchActive ? trimmed : undefined
    })
    const previousRequest = lastLinearRequestRef.current
    const forceRefresh =
      filterForce ||
      (linearRefreshNonce > 0 &&
        previousRequest?.nonce !== linearRefreshNonce &&
        previousRequest?.signature === requestSignature)
    lastLinearRequestRef.current = {
      nonce: linearRefreshNonce,
      signature: requestSignature
    }
    const shouldProbeOnLanding =
      !forceRefresh &&
      cachedResult !== null &&
      !landingLinearRefreshKeysRef.current.has(requestSignature)
    if (shouldProbeOnLanding) {
      landingLinearRefreshKeysRef.current = new Set([
        ...landingLinearRefreshKeysRef.current,
        requestSignature
      ])
    }

    // Why: keep cached rows visible on navigation; only explicit refresh or a true cache miss shows the blocking loading state.
    setLinearLoading(forceRefresh || cachedResult === null)
    const observe = <T extends LinearIssue[] | LinearCollectionResult<LinearIssue>>(
      request: LinearIssueRead<T>
    ) =>
      observeLinearIssueRead(
        request,
        () =>
          !cancelled &&
          lastLinearRequestRef.current?.signature === requestSignature &&
          lastLinearRequestRef.current?.nonce === linearRefreshNonce,
        (lease, view) => {
          if (view.kind === 'abandoned') {
            if (!cancelled) {
              finishLinearLoading(false)
            }
            return
          }
          const result = view.data
          const issues = result ? (Array.isArray(result) ? result : result.items) : null
          const collectionError = result && !Array.isArray(result) ? result.errors?.[0] : undefined
          // 扩页读取成功后再替换当前议题，等待或失败时保留旧页。
          const retainRows =
            retainedLinearRows.length > 0 &&
            (view.kind !== 'data' ||
              (collectionError && issues && issues.length < retainedLinearRows.length))
          consumeLinearRead(lease, view, {
            ...(issues && !retainRows
              ? {
                  data: shouldProbeOnLanding
                    ? reconcileTaskPageLinearIssuesAfterLandingRefresh(retainedLinearRows, issues)
                    : issues
                }
              : {}),
            ...(result && !retainRows
              ? { hasMore: taskPageLinearIssuesHaveMore(result, effectiveLinearIssueLimit) }
              : {}),
            ...(view.kind === 'data' || view.kind === 'error'
              ? {
                  error:
                    view.kind === 'error'
                      ? taskProviderErrorText(linearIssueReadError(view.error))
                      : collectionError
                        ? taskProviderErrorText(linearIssueReadError(collectionError.message))
                        : null
                }
              : {}),
            loading: view.kind === 'loading' && (retainRows || forceRefresh || result === null)
          })
        }
      )
    const release =
      readArgs.kind === 'search'
        ? observe(
            searchLinearIssues(readArgs.query, LINEAR_ITEM_LIMIT, {
              force: forceRefresh || shouldProbeOnLanding,
              sourceContext: linearTaskSourceContext,
              workspaceId: selectedLinearWorkspaceId
            })
          )
        : observe(
            listLinearIssues(listReadArgs, {
              force: forceRefresh || shouldProbeOnLanding,
              sourceContext: linearTaskSourceContext,
              workspaceId: selectedLinearWorkspaceId
            })
          )
    return () => {
      cancelled = true
      release()
    }
  }, [
    taskSource,
    linearMode,
    linearConnected,
    selectedLinearWorkspaceId,
    appliedLinearSearch,
    linearIssueLimit,
    linearRefreshNonce,
    linearAttributeFilter,
    linearAttributeFilterWorkspaceId,
    taskResumeApplied,
    getCachedLinearIssues,
    searchLinearIssues,
    listLinearIssues,
    linearTaskSourceContext,
    linearAttributeFilterReadRef,
    lastLinearRequestRef,
    landingLinearRefreshKeysRef,
    consumeLinearRead,
    finishLinearLoading,
    setLinearError,
    setLinearLoading
  ])

  return model
}
export type TaskPageLinearListEffectsModel = ReturnType<typeof useTaskPageLinearListEffects>
