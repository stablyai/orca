import { recomputeOn } from '@/lib/recompute-on'
import type { TaskPageGroups } from '../task-page-groups'
import { useLinearIssueListResult } from '@/lib/work-items/linear/linear-issue-committed-state'
import { getLinearSourceScope } from '@/store/slices/linear/linear-slice-scope'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import { useAppStore } from '@/store'
import { useState, useRef } from 'react'
import type { LinearCollectionResult } from '../../../../../shared/linear/workspace-types'
import type { LinearIssue } from '../../../../../shared/linear/issue-types'
import type {
  LinearCustomViewSummary,
  LinearProjectSummary
} from '../../../../../shared/linear/project-types'
import { LINEAR_ITEM_LIMIT } from '../task-page-source-context'
export function useTaskPageLinearContextState(
  groups: Pick<TaskPageGroups, 'taskPage' | 'sourceHosts'>
) {
  const { settings } = groups.taskPage
  const { linearTaskSourceContext } = groups.sourceHosts
  const [linearCustomViewsResult, setLinearCustomViewsResult] = useState<
    LinearCollectionResult<LinearCustomViewSummary>
  >({
    items: []
  })
  const [linearCustomViewsLoading, setLinearCustomViewsLoading] = useState(false)
  const [linearCustomViewsError, setLinearCustomViewsError] = useState<string | null>(null)
  const [selectedLinearCustomView, setSelectedLinearCustomView] =
    useState<LinearCustomViewSummary | null>(null)
  const [linearProjectParentView, setLinearProjectParentView] =
    useState<LinearCustomViewSummary | null>(null)
  const [linearCustomViewIssueLimit, setLinearCustomViewIssueLimit] = useState(LINEAR_ITEM_LIMIT)
  const [linearCustomViewIssuePage, setLinearCustomViewIssuePage] = useState(0)
  const [linearCustomViewIssueLoadingTargetPage, setLinearCustomViewIssueLoadingTargetPage] =
    useState<number | null>(null)
  const [linearCustomViewProjectsResult, setLinearCustomViewProjectsResult] = useState<
    LinearCollectionResult<LinearProjectSummary>
  >({
    items: []
  })
  const source = linearTaskSourceContext ?? defaultScopeSource(settings)
  const scopeKey = useAppStore(() => getLinearSourceScope(source).contextKey)
  const linearCustomViewIssueResult = useLinearIssueListResult<LinearCollectionResult<LinearIssue>>(
    JSON.stringify([
      scopeKey,
      selectedLinearCustomView?.id,
      selectedLinearCustomView?.workspaceId,
      selectedLinearCustomView?.model
    ]),
    linearCustomViewIssueLimit,
    { items: [] },
    recomputeOn([scopeKey], () => getLinearSourceScope(source))
  )
  const {
    data: linearCustomViewIssuesResult,
    loading: linearCustomViewContentsLoading,
    error: linearCustomViewContentsError,
    setData: setLinearCustomViewIssuesResult,
    setLoading: setLinearCustomViewContentsLoading,
    setError: setLinearCustomViewContentsError
  } = linearCustomViewIssueResult
  const [linearBoardDraggingIssueId, setLinearBoardDraggingIssueId] = useState<string | null>(null)
  const [linearBoardDragOverKey, setLinearBoardDragOverKey] = useState<string | null>(null)
  const [linearBoardUpdatingIssueIds, setLinearBoardUpdatingIssueIds] = useState<
    ReadonlySet<string>
  >(() => new Set())
  const lastLinearRequestRef = useRef<{
    nonce: number
    signature: string
  } | null>(null)
  const landingLinearRefreshKeysRef = useRef<ReadonlySet<string>>(new Set())
  const linearContextResumeAttemptedRef = useRef(false)
  return {
    linearBoardDrag: {
      linearBoardDraggingIssueId,
      setLinearBoardDraggingIssueId,
      linearBoardDragOverKey,
      setLinearBoardDragOverKey,
      linearBoardUpdatingIssueIds,
      setLinearBoardUpdatingIssueIds
    },
    linearRequests: {
      lastLinearRequestRef,
      landingLinearRefreshKeysRef,
      linearContextResumeAttemptedRef
    },
    linearCustomViews: {
      linearCustomViewsResult,
      setLinearCustomViewsResult,
      linearCustomViewsLoading,
      setLinearCustomViewsLoading,
      linearCustomViewsError,
      setLinearCustomViewsError,
      selectedLinearCustomView,
      setSelectedLinearCustomView,
      linearProjectParentView,
      setLinearProjectParentView,
      linearCustomViewIssuesResult,
      setLinearCustomViewIssuesResult,
      linearCustomViewIssueLimit,
      setLinearCustomViewIssueLimit,
      linearCustomViewIssuePage,
      setLinearCustomViewIssuePage,
      linearCustomViewIssueLoadingTargetPage,
      setLinearCustomViewIssueLoadingTargetPage,
      linearCustomViewProjectsResult,
      setLinearCustomViewProjectsResult,
      linearCustomViewContentsLoading,
      setLinearCustomViewContentsLoading,
      linearCustomViewContentsError,
      setLinearCustomViewContentsError,
      linearCustomViewIssueResult
    }
  }
}
