import { recomputeOn } from '@/lib/recompute-on'
import { useTaskPageLinearContextState } from './use-task-page-linear-context-state'
import type { TaskPageGroups } from '../task-page-groups'
import { useLinearIssueListResult } from '@/lib/work-items/linear/linear-issue-committed-state'
import { getLinearSourceScope } from '@/store/slices/linear/linear-slice-scope'
import { useAllTeamsLinearListExtent } from './issues/use-all-teams-linear-list-extent'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import { useAppStore } from '@/store'
import { useState, useMemo, useRef, useEffect } from 'react'
import { folderWorkspaceToWorktree } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { buildLinearIssueWorkspaceAttachmentIndex } from '@/lib/work-items/linear/linear-issue-workspace-attachment'
import {
  collectLinkedLinearIssueRefsFromWorktrees,
  linkedLinearIssueRefsSignature
} from '@/components/task-page/linear/issues/task-page-linear-in-orca-issues'
import type { LinearMode } from '@/components/task-page/task-page-localized-options'
import {
  type LinearViewMode,
  type LinearGroupBy,
  type LinearOrderBy,
  type LinearDisplayProperty,
  selectLinearWorkspaceIssueFilter,
  DEFAULT_LINEAR_VIEW_MODE,
  DEFAULT_LINEAR_GROUP_BY,
  DEFAULT_LINEAR_ORDER_BY,
  LINEAR_DISPLAY_PROPERTIES
} from '../../../../../shared/linear/issue-view-resume-state'
import type { LinearIssue } from '../../../../../shared/linear/issue-types'
import type { LinearCollectionResult } from '../../../../../shared/linear/workspace-types'
import type {
  LinearProjectSummary,
  LinearProjectDetail
} from '../../../../../shared/linear/project-types'
import { LINEAR_ITEM_LIMIT } from '../task-page-source-context'
import type { LinearIssueAttributeFilter } from '../../../../../shared/linear/issue-attribute-filter'
import {
  linearTeamIdsForHost,
  storedLinearTeamSelection
} from '@/store/slices/linear/linear-team-choice'
import type {
  LinearIssueListFilterRead,
  LinearPrimaryTeamObservation
} from '@/components/task-page/linear/issues/task-page-linear-issue-request'

export function useTaskPageLinearViewState(
  groups: Pick<
    TaskPageGroups,
    'taskPage' | 'repoCatalog' | 'providerStatus' | 'accountScope' | 'sourceHosts' | 'linearTeams'
  >
) {
  const { settings } = groups.taskPage
  const { linearTaskSourceContext } = groups.sourceHosts
  const { allWorktrees, folderWorkspaces } = groups.repoCatalog
  const { linearStatus } = groups.providerStatus
  const { selectedLinearWorkspaceId } = groups.accountScope
  const [linearMode, setLinearMode] = useState<LinearMode>('issues')
  const [linearIssueLimit, setLinearIssueLimit] = useState(LINEAR_ITEM_LIMIT)
  const [linearIssuePage, setLinearIssuePage] = useState(0)
  const [linearIssueLoadingTargetPage, setLinearIssueLoadingTargetPage] = useState<number | null>(
    null
  )
  const [linearSearchInput, setLinearSearchInput] = useState('')
  const [appliedLinearSearch, setAppliedLinearSearch] = useState('')
  const [linearIssueFiltersByWorkspaceId, setLinearIssueFiltersByWorkspaceId] = useState<
    Record<string, LinearIssueAttributeFilter>
  >(() => ({}))
  const linearAttributeFilterWorkspaceId =
    selectedLinearWorkspaceId && selectedLinearWorkspaceId !== 'all'
      ? selectedLinearWorkspaceId
      : null
  const linearAttributeFilter = useMemo(
    () =>
      selectLinearWorkspaceIssueFilter(
        linearIssueFiltersByWorkspaceId,
        linearAttributeFilterWorkspaceId
      ),
    [linearAttributeFilterWorkspaceId, linearIssueFiltersByWorkspaceId]
  )
  // Why: one pass over worktrees per list render; per-row scans re-parsed every link.
  const linearAttachmentWorkspaces = useMemo(
    () => [...allWorktrees, ...folderWorkspaces.map(folderWorkspaceToWorktree)],
    [allWorktrees, folderWorkspaces]
  )
  const linearIssueAttachmentIndex = useMemo(
    () => buildLinearIssueWorkspaceAttachmentIndex(linearAttachmentWorkspaces),
    [linearAttachmentWorkspaces]
  )
  const inOrcaLinkedLinearRefs = useMemo(
    () =>
      collectLinkedLinearIssueRefsFromWorktrees(linearAttachmentWorkspaces, {
        workspaceId: selectedLinearWorkspaceId,
        workspaces: linearStatus.workspaces ?? []
      }),
    [linearAttachmentWorkspaces, linearStatus.workspaces, selectedLinearWorkspaceId]
  )
  const inOrcaLinkedLinearRefsSignature = useMemo(
    () => linkedLinearIssueRefsSignature(inOrcaLinkedLinearRefs),
    [inOrcaLinkedLinearRefs]
  )
  const inOrcaLinkedLinearRefsRef = useRef(inOrcaLinkedLinearRefs)
  // Keep latest linked refs for the in-orca loader without re-running it on identity churn.
  useEffect(() => {
    inOrcaLinkedLinearRefsRef.current = inOrcaLinkedLinearRefs
  }, [inOrcaLinkedLinearRefs])

  const source = linearTaskSourceContext ?? defaultScopeSource(settings)
  const scopeKey = useAppStore(() => getLinearSourceScope(source).contextKey)
  const scope = recomputeOn([scopeKey], () => getLinearSourceScope(source))
  // Memoize normalized selection because its render-time reconcile would otherwise rerun on every render.
  const rawLinearTeamSelection = settings?.defaultLinearTeamSelection
  const defaultLinearTeamSelection = useMemo(
    () => storedLinearTeamSelection(rawLinearTeamSelection),
    [rawLinearTeamSelection]
  )
  const [linearTeamSelection, setLinearTeamSelection] = useState<ReadonlySet<string>>(() => {
    if (!defaultLinearTeamSelection) {
      return new Set<string>()
    }
    return new Set(defaultLinearTeamSelection)
  })
  const allTeamsListExtent = useAllTeamsLinearListExtent(
    scope,
    selectedLinearWorkspaceId,
    linearAttributeFilter
  )
  const listsIssues = linearMode === 'issues' && !appliedLinearSearch.trim()
  // The list view already filters by team, so only a truncated list needs a read of its own.
  const linearTeamKey =
    listsIssues && allTeamsListExtent === 'truncated'
      ? linearTeamIdsForHost(groups.linearTeams.availableTeams, linearTeamSelection)?.join()
      : undefined
  const [pagedLinearTeamKey, setPagedLinearTeamKey] = useState(linearTeamKey)
  // Reset in render: an effect would first read the new teams at the old limit.
  if (pagedLinearTeamKey !== linearTeamKey) {
    setPagedLinearTeamKey(linearTeamKey)
    setLinearIssueLimit(LINEAR_ITEM_LIMIT)
    setLinearIssuePage(0)
    setLinearIssueLoadingTargetPage(null)
  }
  // A lower limit would cut a list that is already loaded in full.
  if (
    listsIssues &&
    typeof allTeamsListExtent === 'number' &&
    linearIssueLimit !== allTeamsListExtent
  ) {
    setLinearIssueLimit(allTeamsListExtent)
  }
  const linearIssueResult = useLinearIssueListResult<LinearIssue[]>(
    JSON.stringify([
      scopeKey,
      selectedLinearWorkspaceId,
      linearMode,
      appliedLinearSearch,
      linearAttributeFilter,
      linearTeamKey,
      linearMode === 'in-orca' ? inOrcaLinkedLinearRefsSignature : null
    ]),
    linearIssueLimit,
    [],
    scope
  )
  const {
    data: linearIssues,
    loading: linearLoading,
    error: linearError,
    hasMore: linearIssuesHasMore,
    setData: setLinearIssues,
    setLoading: setLinearLoading,
    setError: setLinearError,
    setHasMore: setLinearIssuesHasMore
  } = linearIssueResult
  const linearAttributeFilterReadRef = useRef<LinearIssueListFilterRead | null>(null)
  const linearPrimaryTeamRef = useRef<LinearPrimaryTeamObservation | null>(null)
  const [linearViewMode, setLinearViewMode] = useState<LinearViewMode>(DEFAULT_LINEAR_VIEW_MODE)
  const [linearGroupBy, setLinearGroupBy] = useState<LinearGroupBy>(DEFAULT_LINEAR_GROUP_BY)
  const [linearOrderBy, setLinearOrderBy] = useState<LinearOrderBy>(DEFAULT_LINEAR_ORDER_BY)
  const [linearDisplayProperties, setLinearDisplayProperties] = useState<
    ReadonlySet<LinearDisplayProperty>
  >(() => new Set(LINEAR_DISPLAY_PROPERTIES))
  const [linearTeamPropertyTouched, setLinearTeamPropertyTouched] = useState(false)
  const [linearRefreshNonce, setLinearRefreshNonce] = useState(0)
  const [linearProjectSearchInput, setLinearProjectSearchInput] = useState('')
  const [appliedLinearProjectSearch, setAppliedLinearProjectSearch] = useState('')
  const [linearProjectsResult, setLinearProjectsResult] = useState<
    LinearCollectionResult<LinearProjectSummary>
  >({
    items: []
  })
  const [linearProjectsLoading, setLinearProjectsLoading] = useState(false)
  const [linearProjectsError, setLinearProjectsError] = useState<string | null>(null)
  const [selectedLinearProject, setSelectedLinearProject] = useState<LinearProjectSummary | null>(
    null
  )
  const [selectedLinearProjectDetail, setSelectedLinearProjectDetail] =
    useState<LinearProjectDetail | null>(null)
  const [linearProjectDetailLoading, setLinearProjectDetailLoading] = useState(false)
  const [linearProjectDetailError, setLinearProjectDetailError] = useState<string | null>(null)
  const [linearProjectTab, setLinearProjectTab] = useState<LinearProjectTab>('overview')
  const [linearProjectIssueLimit, setLinearProjectIssueLimit] = useState(LINEAR_ITEM_LIMIT)
  const [linearProjectIssuePage, setLinearProjectIssuePage] = useState(0)
  const [linearProjectIssueLoadingTargetPage, setLinearProjectIssueLoadingTargetPage] = useState<
    number | null
  >(null)
  const linearProjectIssueResult = useLinearIssueListResult<LinearCollectionResult<LinearIssue>>(
    JSON.stringify([
      scopeKey,
      selectedLinearProject?.id,
      selectedLinearProject?.workspaceId,
      linearProjectTab
    ]),
    linearProjectIssueLimit,
    { items: [] },
    scope
  )
  const {
    data: linearProjectIssuesResult,
    loading: linearProjectIssuesLoading,
    error: linearProjectIssuesError,
    setData: setLinearProjectIssuesResult,
    setLoading: setLinearProjectIssuesLoading,
    setError: setLinearProjectIssuesError
  } = linearProjectIssueResult
  const linearContext = useTaskPageLinearContextState(groups)
  return {
    ...linearContext,
    linearAttachments: {
      linearAttachmentWorkspaces,
      linearIssueAttachmentIndex,
      inOrcaLinkedLinearRefsSignature,
      inOrcaLinkedLinearRefsRef
    },
    linearTeamChoice: {
      defaultLinearTeamSelection,
      linearTeamSelection,
      setLinearTeamSelection
    },
    linearIssueList: {
      linearTeamKey,
      linearIssues,
      setLinearIssues,
      linearIssueLimit,
      setLinearIssueLimit,
      linearIssuePage,
      setLinearIssuePage,
      linearIssueLoadingTargetPage,
      setLinearIssueLoadingTargetPage,
      linearIssuesHasMore,
      setLinearIssuesHasMore,
      linearLoading,
      setLinearLoading,
      linearError,
      setLinearError,
      linearSearchInput,
      setLinearSearchInput,
      appliedLinearSearch,
      setAppliedLinearSearch,
      linearIssueResult
    },
    linearFilterState: {
      linearIssueFiltersByWorkspaceId,
      setLinearIssueFiltersByWorkspaceId,
      linearAttributeFilterWorkspaceId,
      linearAttributeFilter,
      linearAttributeFilterReadRef,
      linearPrimaryTeamRef
    },
    linearProjectList: {
      linearProjectSearchInput,
      setLinearProjectSearchInput,
      appliedLinearProjectSearch,
      setAppliedLinearProjectSearch,
      linearProjectsResult,
      setLinearProjectsResult,
      linearProjectsLoading,
      setLinearProjectsLoading,
      linearProjectsError,
      setLinearProjectsError
    },
    linearView: {
      linearMode,
      setLinearMode,
      linearViewMode,
      setLinearViewMode,
      linearGroupBy,
      setLinearGroupBy,
      linearOrderBy,
      setLinearOrderBy,
      linearDisplayProperties,
      setLinearDisplayProperties,
      linearTeamPropertyTouched,
      setLinearTeamPropertyTouched,
      linearRefreshNonce,
      setLinearRefreshNonce
    },
    linearProject: {
      selectedLinearProject,
      setSelectedLinearProject,
      selectedLinearProjectDetail,
      setSelectedLinearProjectDetail,
      linearProjectDetailLoading,
      setLinearProjectDetailLoading,
      linearProjectDetailError,
      setLinearProjectDetailError,
      linearProjectTab,
      setLinearProjectTab,
      linearProjectIssuesResult,
      setLinearProjectIssuesResult,
      linearProjectIssueLimit,
      setLinearProjectIssueLimit,
      linearProjectIssuePage,
      setLinearProjectIssuePage,
      linearProjectIssueLoadingTargetPage,
      setLinearProjectIssueLoadingTargetPage,
      linearProjectIssuesLoading,
      setLinearProjectIssuesLoading,
      linearProjectIssuesError,
      setLinearProjectIssuesError,
      linearProjectIssueResult
    }
  }
}

export type LinearProjectTab = 'overview' | 'issues'
