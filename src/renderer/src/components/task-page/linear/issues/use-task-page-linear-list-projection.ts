import type { TaskPageLinearListSelectionModel } from './use-task-page-linear-list-selection'
import { useMemo, useCallback, useEffect } from 'react'
import { filterLinearIssuesBySearchQuery } from '@/components/task-page/linear/issues/task-page-linear-in-orca-issues'
import {
  clampLinearIssueListLimit,
  LINEAR_ISSUE_LIST_MAX
} from '../../../../../../shared/linear/issue-read-limits'
import { compareLinearIssues } from './task-page-linear-issue-grouping'
import { settleTaskPageLinearIssueTargetPage } from './task-page-linear-cache-selectors'
import { LINEAR_ITEM_LIMIT } from '../../task-page-source-context'
import { useTaskPageLinearListPresentation } from './use-task-page-linear-list-presentation'
export function useTaskPageLinearListProjectionPrelude(model: TaskPageLinearListSelectionModel) {
  const {
    linearMode,
    setLinearIssueLimit,
    setLinearIssuePage,
    setLinearIssueLoadingTargetPage,
    appliedLinearSearch,
    linearOrderBy,
    selectedLinearWorkspaceId,
    linearError,
    linearErrorIsPartial,
    linearProjectIssuesError,
    linearCustomViewContentsError,
    selectedLinearProject,
    linearProjectTab,
    setLinearProjectIssueLimit,
    setLinearProjectIssuePage,
    setLinearProjectIssueLoadingTargetPage,
    selectedLinearCustomView,
    setLinearCustomViewIssueLimit,
    setLinearCustomViewIssuePage,
    setLinearCustomViewIssueLoadingTargetPage,
    linearTeamSelection,
    activeLinearIssues,
    activeLinearIssueLoading,
    activeLinearIssueError,
    activeLinearIssueContextLabel,
    activeLinearIssuePage,
    activeLinearIssueLoadingTargetPage,
    activeLinearIssueCanRequestMore,
    activeLinearIssueLimit,
    displayedLinearIssues
  } = model
  const filteredLinearIssues = useMemo(() => {
    const searchedIssues =
      linearMode === 'in-orca'
        ? filterLinearIssuesBySearchQuery(displayedLinearIssues, appliedLinearSearch)
        : displayedLinearIssues
    // Linked-workspace mode has no fetch-more path; team filtering would silently hide linked tickets.
    if (activeLinearIssueContextLabel || linearMode === 'in-orca') {
      return searchedIssues
    }
    // Why: team options can arrive after issue rows render; treat an empty selection as "all" until reconciliation sets teams.
    if (searchedIssues.length > 0 && linearTeamSelection.size === 0) {
      return searchedIssues
    }
    return searchedIssues.filter((issue) => linearTeamSelection.has(issue.team.id))
  }, [
    activeLinearIssueContextLabel,
    appliedLinearSearch,
    displayedLinearIssues,
    linearMode,
    linearTeamSelection
  ])
  const orderedLinearIssues = useMemo(
    () => [...filteredLinearIssues].sort((a, b) => compareLinearIssues(a, b, linearOrderBy)),
    [filteredLinearIssues, linearOrderBy]
  )
  const loadedLinearIssuePages = Math.max(
    1,
    Math.ceil(orderedLinearIssues.length / LINEAR_ITEM_LIMIT)
  )
  const pendingUnloadedPage =
    activeLinearIssueLoadingTargetPage !== null &&
    activeLinearIssueLoadingTargetPage >= loadedLinearIssuePages
  // In 'all', the error can be one workspace's, which must not stop paging the others.
  const activeLinearIssueReadFailed =
    selectedLinearWorkspaceId !== 'all'
      ? activeLinearIssueError !== null
      : selectedLinearProject && linearProjectTab === 'issues'
        ? linearProjectIssuesError !== null
        : selectedLinearCustomView?.model === 'issue'
          ? linearCustomViewContentsError !== null
          : linearError !== null && !linearErrorIsPartial
  const linearIssueTotalPages =
    orderedLinearIssues.length === 0
      ? 1
      : loadedLinearIssuePages +
        (pendingUnloadedPage || (activeLinearIssueCanRequestMore && !activeLinearIssueReadFailed)
          ? 1
          : 0)
  const visibleLinearIssuePage = Math.min(
    activeLinearIssuePage,
    Math.max(0, loadedLinearIssuePages - 1)
  )
  const pagedLinearIssues = useMemo(() => {
    const start = visibleLinearIssuePage * LINEAR_ITEM_LIMIT
    return orderedLinearIssues.slice(start, start + LINEAR_ITEM_LIMIT)
  }, [orderedLinearIssues, visibleLinearIssuePage])
  const showLinearIssuePagination =
    orderedLinearIssues.length > 0 &&
    linearIssueTotalPages > 1 &&
    !(activeLinearIssueLoading && activeLinearIssues.length === 0)
  const setActiveLinearIssuePage = useCallback(
    (page: number) => {
      if (selectedLinearProject && linearProjectTab === 'issues') {
        setLinearProjectIssuePage(page)
      } else if (selectedLinearCustomView?.model === 'issue') {
        setLinearCustomViewIssuePage(page)
      } else {
        setLinearIssuePage(page)
      }
    },
    [
      linearProjectTab,
      selectedLinearCustomView?.model,
      selectedLinearProject,
      setLinearIssuePage,
      setLinearProjectIssuePage,
      setLinearCustomViewIssuePage
    ]
  )
  const setActiveLinearIssueLoadingTargetPage = useCallback(
    (page: number | null) => {
      if (selectedLinearProject && linearProjectTab === 'issues') {
        setLinearProjectIssueLoadingTargetPage(page)
      } else if (selectedLinearCustomView?.model === 'issue') {
        setLinearCustomViewIssueLoadingTargetPage(page)
      } else {
        setLinearIssueLoadingTargetPage(page)
      }
    },
    [
      linearProjectTab,
      selectedLinearCustomView?.model,
      selectedLinearProject,
      setLinearIssueLoadingTargetPage,
      setLinearCustomViewIssueLoadingTargetPage,
      setLinearProjectIssueLoadingTargetPage
    ]
  )
  const ensureActiveLinearIssueLimit = useCallback(
    (targetLimit: number) => {
      const nextLimit = Math.min(clampLinearIssueListLimit(targetLimit), LINEAR_ISSUE_LIST_MAX)
      if (selectedLinearProject && linearProjectTab === 'issues') {
        setLinearProjectIssueLimit((limit) => Math.max(limit, nextLimit))
      } else if (selectedLinearCustomView?.model === 'issue') {
        setLinearCustomViewIssueLimit((limit) => Math.max(limit, nextLimit))
      } else {
        setLinearIssueLimit((limit) => Math.max(limit, nextLimit))
      }
    },
    [
      linearProjectTab,
      selectedLinearCustomView?.model,
      selectedLinearProject,
      setLinearIssueLimit,
      setLinearCustomViewIssueLimit,
      setLinearProjectIssueLimit
    ]
  )
  const handleLinearIssuePageChange = useCallback(
    (page: number) => {
      if (page < loadedLinearIssuePages) {
        setActiveLinearIssuePage(page)
        setActiveLinearIssueLoadingTargetPage(null)
        return
      }

      // Why: Linear reads are cached as an expanded prefix; a page jump expands it and commits once enough rows arrive.
      setActiveLinearIssueLoadingTargetPage(page)
      ensureActiveLinearIssueLimit((page + 1) * LINEAR_ITEM_LIMIT)
    },
    [
      ensureActiveLinearIssueLimit,
      loadedLinearIssuePages,
      setActiveLinearIssueLoadingTargetPage,
      setActiveLinearIssuePage
    ]
  )
  const showLinearEmptyFilteredLoadMore =
    orderedLinearIssues.length === 0 &&
    !activeLinearIssueReadFailed &&
    activeLinearIssueCanRequestMore
  const handleLinearEmptyFilteredLoadMore = useCallback(() => {
    setActiveLinearIssueLoadingTargetPage(null)
    ensureActiveLinearIssueLimit(activeLinearIssueLimit + LINEAR_ITEM_LIMIT)
  }, [activeLinearIssueLimit, ensureActiveLinearIssueLimit, setActiveLinearIssueLoadingTargetPage])
  useEffect(() => {
    if (activeLinearIssueLoading || activeLinearIssueLoadingTargetPage === null) {
      return
    }
    const settledPage = settleTaskPageLinearIssueTargetPage({
      page: activeLinearIssueLoadingTargetPage,
      loadedPages: loadedLinearIssuePages,
      canRequestMore: activeLinearIssueCanRequestMore,
      hasError: activeLinearIssueReadFailed
    })
    if (settledPage !== null) {
      setActiveLinearIssuePage(settledPage)
      setActiveLinearIssueLoadingTargetPage(null)
      return
    }

    // Why: local filtering can leave the next page short, so keep expanding the prefix until the page exists or Linear is exhausted.
    ensureActiveLinearIssueLimit(activeLinearIssueLimit + LINEAR_ITEM_LIMIT)
  }, [
    activeLinearIssueCanRequestMore,
    activeLinearIssueReadFailed,
    activeLinearIssueLimit,
    activeLinearIssueLoading,
    activeLinearIssueLoadingTargetPage,
    ensureActiveLinearIssueLimit,
    loadedLinearIssuePages,
    setActiveLinearIssueLoadingTargetPage,
    setActiveLinearIssuePage
  ])
  useEffect(() => {
    if (
      activeLinearIssueLoading ||
      activeLinearIssueLoadingTargetPage !== null ||
      activeLinearIssuePage <= visibleLinearIssuePage
    ) {
      return
    }
    setActiveLinearIssuePage(visibleLinearIssuePage)
  }, [
    activeLinearIssueLoading,
    activeLinearIssueLoadingTargetPage,
    activeLinearIssuePage,
    setActiveLinearIssuePage,
    visibleLinearIssuePage
  ])
  const nextModel = model as typeof model & {
    filteredLinearIssues: typeof filteredLinearIssues
    orderedLinearIssues: typeof orderedLinearIssues
    loadedLinearIssuePages: typeof loadedLinearIssuePages
    linearIssueTotalPages: typeof linearIssueTotalPages
    visibleLinearIssuePage: typeof visibleLinearIssuePage
    pagedLinearIssues: typeof pagedLinearIssues
    showLinearIssuePagination: typeof showLinearIssuePagination
    setActiveLinearIssuePage: typeof setActiveLinearIssuePage
    setActiveLinearIssueLoadingTargetPage: typeof setActiveLinearIssueLoadingTargetPage
    ensureActiveLinearIssueLimit: typeof ensureActiveLinearIssueLimit
    handleLinearIssuePageChange: typeof handleLinearIssuePageChange
    showLinearEmptyFilteredLoadMore: typeof showLinearEmptyFilteredLoadMore
    handleLinearEmptyFilteredLoadMore: typeof handleLinearEmptyFilteredLoadMore
  }
  nextModel.filteredLinearIssues = filteredLinearIssues
  nextModel.orderedLinearIssues = orderedLinearIssues
  nextModel.loadedLinearIssuePages = loadedLinearIssuePages
  nextModel.linearIssueTotalPages = linearIssueTotalPages
  nextModel.visibleLinearIssuePage = visibleLinearIssuePage
  nextModel.pagedLinearIssues = pagedLinearIssues
  nextModel.showLinearIssuePagination = showLinearIssuePagination
  nextModel.setActiveLinearIssuePage = setActiveLinearIssuePage
  nextModel.setActiveLinearIssueLoadingTargetPage = setActiveLinearIssueLoadingTargetPage
  nextModel.ensureActiveLinearIssueLimit = ensureActiveLinearIssueLimit
  nextModel.handleLinearIssuePageChange = handleLinearIssuePageChange
  nextModel.showLinearEmptyFilteredLoadMore = showLinearEmptyFilteredLoadMore
  nextModel.handleLinearEmptyFilteredLoadMore = handleLinearEmptyFilteredLoadMore
  return nextModel
}
export type TaskPageLinearListProjectionPreludeModel = ReturnType<
  typeof useTaskPageLinearListProjectionPrelude
>
export function useTaskPageLinearListProjection(model: TaskPageLinearListSelectionModel) {
  const projectionModel = useTaskPageLinearListProjectionPrelude(model)
  return useTaskPageLinearListPresentation(projectionModel)
}
export type TaskPageLinearListProjectionModel = ReturnType<typeof useTaskPageLinearListProjection>
