import type { TaskPageGroups } from '../../task-page-groups'
import { appStoreActions } from '@/store/actions'
import {
  observeLinearIssueRead,
  type LinearIssueRead
} from '@/store/slices/linear/linear-issue-read-lifecycle'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import type { LinearCollectionResult } from '../../../../../../shared/linear/workspace-types'
import { taskProviderErrorText } from '@/lib/work-items/task-provider-error-copy'
import { useEffect, useEffectEvent } from 'react'
import { isIntegrationCredentialDecryptionError } from '../../../../../../shared/secure-storage/integration-credential-errors'
import { useTaskPageLinearViewPersistence } from './use-task-page-linear-view-persistence'
import { clampLinearIssueListLimit } from '../../../../../../shared/linear/issue-read-limits'
import {
  buildLinearIssueListReadArgs,
  type LinearIssueListFilterRead,
  shouldForceLinearIssueListRead,
  buildLinearIssueListRequestSignature
} from '@/components/task-page/linear/issues/task-page-linear-issue-request'
import { linearIssueAttributeFilterSignature } from '../../../../../../shared/linear/issue-attribute-filter'
import { isLinearIssueAttributeFilterUnsupportedError } from '@/runtime/linear/runtime-linear-client'
import { linearIssueReadError } from '@/lib/work-items/linear/linear-read-error'
import {
  taskPageLinearIssuesHaveMore,
  reconcileTaskPageLinearIssuesAfterLandingRefresh,
  shouldRetainTaskPageLinearIssues,
  updateRetainedTaskPageLinearIssues
} from './task-page-linear-cache-selectors'
import { LINEAR_ITEM_LIMIT } from '../../task-page-source-context'
import { useTaskSearchDebouncedApply } from '../../use-task-search-debounced-apply'
export function useTaskPageLinearListEffects(
  groups: Pick<
    TaskPageGroups,
    | 'providerStatus'
    | 'accountScope'
    | 'sourceState'
    | 'sourceHosts'
    | 'resumeState'
    | 'linearIssueList'
    | 'linearFilterState'
    | 'linearView'
    | 'linearProject'
    | 'linearRequests'
    | 'linearCustomViews'
  >
) {
  const { linearConnected } = groups.providerStatus
  const { selectedLinearWorkspaceId } = groups.accountScope
  const { taskSource } = groups.sourceState
  const { linearTaskSourceContext } = groups.sourceHosts
  const { taskResumeApplied } = groups.resumeState
  const {
    linearIssueResult: {
      read: consumeLinearRead,
      setLoading: finishLinearLoading,
      data: linearRows
    },
    linearTeamKey,
    linearIssueLimit,
    setLinearIssueLimit,
    setLinearIssuePage,
    setLinearIssueLoadingTargetPage,
    setLinearLoading,
    setLinearError,
    linearSearchInput,
    appliedLinearSearch,
    setAppliedLinearSearch
  } = groups.linearIssueList
  const { linearAttributeFilterWorkspaceId, linearAttributeFilter, linearAttributeFilterReadRef } =
    groups.linearFilterState
  const { linearMode, linearRefreshNonce } = groups.linearView
  const { selectedLinearProject } = groups.linearProject
  const { lastLinearRequestRef, landingLinearRefreshKeysRef } = groups.linearRequests
  const { selectedLinearCustomView } = groups.linearCustomViews
  const { searchLinearIssues, listLinearIssues, getCachedLinearIssues } = appStoreActions
  const getLinearRows = useEffectEvent(() => linearRows)
  // Why: debounce the Linear search input so we don't fire a request per keystroke (matching GitHub search).
  useTaskSearchDebouncedApply(linearSearchInput, taskResumeApplied, setAppliedLinearSearch)
  useTaskPageLinearViewPersistence(groups)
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
    let cancelled = false
    // Why: keep an unreadable-login error up during the re-read so the Reconnect card doesn't flash.
    setLinearError((current) =>
      current && isIntegrationCredentialDecryptionError(current) ? current : null
    )
    const trimmed = appliedLinearSearch.trim()
    const effectiveLinearIssueLimit = clampLinearIssueListLimit(linearIssueLimit)
    const searchActive = trimmed.length > 0
    const teamIds = linearTeamKey?.split(',')
    const listReadArgs = buildLinearIssueListReadArgs({
      filter: 'all',
      limit: effectiveLinearIssueLimit,
      teamIds,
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
      teamIds,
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
          // The host refused this filter, so rows read without it must go.
          const filterRefused =
            view.kind === 'error' && isLinearIssueAttributeFilterUnsupportedError(view.error)
          const issues = filterRefused
            ? []
            : result
              ? Array.isArray(result)
                ? result
                : result.items
              : null
          const collectionError = result && !Array.isArray(result) ? result.errors?.[0] : undefined
          const retainRows =
            !filterRefused && shouldRetainTaskPageLinearIssues(getLinearRows().length, view)
          consumeLinearRead(lease, view, {
            ...(issues
              ? {
                  data: retainRows
                    ? updateRetainedTaskPageLinearIssues(getLinearRows(), issues)
                    : shouldProbeOnLanding
                      ? reconcileTaskPageLinearIssuesAfterLandingRefresh(getLinearRows(), issues)
                      : issues
                }
              : {}),
            ...(filterRefused
              ? { hasMore: false }
              : result && !retainRows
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
    linearTeamKey,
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
}
