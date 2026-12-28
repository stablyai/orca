import type { TaskPageGroups } from '../../task-page-groups'
import { appStoreActions } from '@/store/actions'
import { observeLinearIssueRead } from '@/store/slices/linear/linear-issue-read-lifecycle'
import { linearIssueReadError } from '@/lib/work-items/linear/linear-read-error'
import { taskProviderErrorText } from '@/lib/work-items/task-provider-error-copy'
import {
  shouldRetainTaskPageLinearIssues,
  updateRetainedTaskPageLinearIssues
} from '../issues/task-page-linear-cache-selectors'
import { useEffect, useEffectEvent } from 'react'

import { LINEAR_ITEM_LIMIT } from '../../task-page-source-context'
import type { LinearCollectionResult } from '../../../../../../shared/linear/workspace-types'
import type {
  LinearCustomViewSummary,
  LinearCustomViewModel
} from '../../../../../../shared/linear/project-types'
import { clampLinearIssueListLimit } from '../../../../../../shared/linear/issue-read-limits'
export function useTaskPageLinearCustomViewEffects(
  groups: Pick<
    TaskPageGroups,
    | 'providerStatus'
    | 'accountScope'
    | 'sourceState'
    | 'sourceHosts'
    | 'resumeState'
    | 'linearDetail'
    | 'linearView'
    | 'linearCustomViews'
    | 'linearListPage'
  >
) {
  const { linearConnected } = groups.providerStatus
  const { selectedLinearWorkspaceId } = groups.accountScope
  const { taskSource } = groups.sourceState
  const { linearTaskSourceContext } = groups.sourceHosts
  const { taskResumeApplied } = groups.resumeState
  const {
    selectedLinearIssueId,
    selectedLinearIssueCanFloat,
    setSelectedLinearIssue,
    linearSelectionRequest
  } = groups.linearDetail
  const { linearMode, linearRefreshNonce } = groups.linearView
  const {
    setLinearCustomViewsResult,
    setLinearCustomViewsLoading,
    setLinearCustomViewsError,
    selectedLinearCustomView,
    setLinearCustomViewIssuesResult,
    linearCustomViewIssueResult: {
      read: consumeLinearRead,
      setLoading: finishLinearLoading,
      data: currentCustomViewIssues
    },
    linearCustomViewIssueLimit,
    setLinearCustomViewProjectsResult,
    setLinearCustomViewContentsLoading,
    setLinearCustomViewContentsError
  } = groups.linearCustomViews
  const { filteredLinearIssues } = groups.linearListPage
  const {
    getCachedLinearCustomViews,
    listLinearCustomViews,
    listLinearCustomViewIssues,
    listLinearCustomViewProjects
  } = appStoreActions
  const getCustomViewIssues = useEffectEvent(() => currentCustomViewIssues)
  useEffect(() => {
    if (!taskResumeApplied || taskSource !== 'linear' || linearMode !== 'views') {
      return
    }
    if (!linearConnected || selectedLinearCustomView) {
      return
    }
    let cancelled = false
    const cachedResults = LINEAR_CUSTOM_VIEW_MODELS.map((model) =>
      getCachedLinearCustomViews(model, LINEAR_ITEM_LIMIT, undefined, {
        sourceContext: linearTaskSourceContext
      })
    )
    const allCached = cachedResults.every(
      (result): result is LinearCollectionResult<LinearCustomViewSummary> => result !== null
    )
    if (allCached) {
      setLinearCustomViewsResult(mergeLinearCollectionResults(cachedResults))
    }
    const force = linearRefreshNonce > 0
    setLinearCustomViewsLoading(force || !allCached)
    setLinearCustomViewsError(null)
    // Why: the Views tab already has a Model column, so list both models rather than add a redundant Issues/Projects switch.
    void Promise.all(
      LINEAR_CUSTOM_VIEW_MODELS.map((model) =>
        listLinearCustomViews(model, LINEAR_ITEM_LIMIT, undefined, {
          force,
          sourceContext: linearTaskSourceContext
        })
      )
    )
      .then((result) => {
        if (!cancelled) {
          setLinearCustomViewsResult(mergeLinearCollectionResults(result))
          setLinearCustomViewsLoading(false)
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setLinearCustomViewsError(taskProviderErrorText(linearIssueReadError(error)))
          setLinearCustomViewsLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [
    taskResumeApplied,
    taskSource,
    linearMode,
    linearConnected,
    selectedLinearWorkspaceId,
    selectedLinearCustomView,
    linearRefreshNonce,
    getCachedLinearCustomViews,
    listLinearCustomViews,
    linearTaskSourceContext,
    setLinearCustomViewsError,
    setLinearCustomViewsLoading,
    setLinearCustomViewsResult
  ])
  useEffect(() => {
    if (!selectedLinearCustomView?.workspaceId) {
      setLinearCustomViewIssuesResult({
        items: []
      })
      setLinearCustomViewProjectsResult({
        items: []
      })
      return
    }
    let cancelled = false
    setLinearCustomViewContentsLoading(true)
    setLinearCustomViewContentsError(null)
    const issueLimit = clampLinearIssueListLimit(linearCustomViewIssueLimit)
    let release = () => {}
    if (selectedLinearCustomView.model === 'issue') {
      release = observeLinearIssueRead(
        listLinearCustomViewIssues(
          selectedLinearCustomView.id,
          selectedLinearCustomView.workspaceId,
          issueLimit,
          { force: linearRefreshNonce > 0, sourceContext: linearTaskSourceContext }
        ),
        () => !cancelled,
        (lease, view) => {
          if (view.kind === 'abandoned') {
            if (!cancelled) {
              finishLinearLoading(false)
            }
            return
          }
          const collectionError = view.data?.errors?.[0]
          const current = getCustomViewIssues()
          const retainRows = shouldRetainTaskPageLinearIssues(current.items.length, view)
          consumeLinearRead(lease, view, {
            ...(view.data
              ? {
                  data: retainRows
                    ? {
                        ...current,
                        items: updateRetainedTaskPageLinearIssues(current.items, view.data.items)
                      }
                    : view.data
                }
              : {}),
            error:
              view.kind === 'error'
                ? taskProviderErrorText(linearIssueReadError(view.error))
                : view.kind === 'data' && collectionError
                  ? taskProviderErrorText(linearIssueReadError(collectionError.message))
                  : null,
            loading: view.kind === 'loading'
          })
        }
      )
    } else {
      void listLinearCustomViewProjects(
        selectedLinearCustomView.id,
        selectedLinearCustomView.workspaceId,
        LINEAR_ITEM_LIMIT,
        { force: linearRefreshNonce > 0, sourceContext: linearTaskSourceContext }
      )
        .then((result) => {
          if (!cancelled) {
            setLinearCustomViewProjectsResult(result)
            setLinearCustomViewContentsLoading(false)
          }
        })
        .catch((error) => {
          if (!cancelled) {
            setLinearCustomViewContentsError(taskProviderErrorText(linearIssueReadError(error)))
            setLinearCustomViewContentsLoading(false)
          }
        })
    }
    return () => {
      cancelled = true
      release()
    }
  }, [
    consumeLinearRead,
    finishLinearLoading,
    linearRefreshNonce,
    linearCustomViewIssueLimit,
    listLinearCustomViewIssues,
    listLinearCustomViewProjects,
    linearTaskSourceContext,
    selectedLinearCustomView,
    setLinearCustomViewContentsLoading,
    setLinearCustomViewContentsError,
    setLinearCustomViewProjectsResult,
    setLinearCustomViewIssuesResult
  ])
  useEffect(() => {
    if (!taskResumeApplied || taskSource !== 'linear' || !selectedLinearIssueId) {
      return
    }
    // Why: an observed invalid selection can clear only the request it observed.
    if (
      !linearConnected ||
      (!selectedLinearIssueCanFloat &&
        !filteredLinearIssues.some((issue) => issue.id === selectedLinearIssueId))
    ) {
      setSelectedLinearIssue(null, { expectedSelection: linearSelectionRequest })
    }
  }, [
    setSelectedLinearIssue,
    linearSelectionRequest,
    filteredLinearIssues,
    linearConnected,
    selectedLinearIssueCanFloat,
    selectedLinearIssueId,
    taskResumeApplied,
    taskSource
  ])
}
export const LINEAR_CUSTOM_VIEW_MODELS = [
  'issue',
  'project'
] satisfies readonly LinearCustomViewModel[]

export function mergeLinearCollectionResults<T>(
  results: LinearCollectionResult<T>[]
): LinearCollectionResult<T> {
  const errors = results.flatMap((result) => result.errors ?? [])
  return {
    items: results.flatMap((result) => result.items),
    ...(errors.length > 0
      ? {
          errors
        }
      : {}),
    ...(results.some((result) => result.hasMore)
      ? {
          hasMore: true
        }
      : {})
  }
}
