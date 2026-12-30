import type { TaskPageGroups } from '../../task-page-groups'
import { useMemo, useCallback, useEffect } from 'react'
import { filterLinearIssuesBySearchQuery } from '@/components/task-page/linear/issues/task-page-linear-in-orca-issues'
import {
  clampLinearIssueListLimit,
  LINEAR_ISSUE_LIST_MAX
} from '../../../../../../shared/linear/issue-read-limits'
import { compareLinearIssues } from './task-page-linear-issue-grouping'
import { settleTaskPageLinearIssueTargetPage } from './task-page-linear-cache-selectors'
import { LINEAR_ITEM_LIMIT } from '../../task-page-source-context'
export function useTaskPageLinearListProjection(
  groups: Pick<
    TaskPageGroups,
    | 'linearIssueList'
    | 'linearView'
    | 'linearProject'
    | 'linearCustomViews'
    | 'linearTeamPicker'
    | 'activeLinearList'
  >
) {
  const {
    setLinearIssueLimit,
    setLinearIssuePage,
    setLinearIssueLoadingTargetPage,
    appliedLinearSearch,
    linearListLoadedWhole
  } = groups.linearIssueList
  const { linearMode, linearOrderBy } = groups.linearView
  const {
    selectedLinearProject,
    linearProjectTab,
    setLinearProjectIssueLimit,
    setLinearProjectIssuePage,
    setLinearProjectIssueLoadingTargetPage
  } = groups.linearProject
  const {
    selectedLinearCustomView,
    setLinearCustomViewIssueLimit,
    setLinearCustomViewIssuePage,
    setLinearCustomViewIssueLoadingTargetPage
  } = groups.linearCustomViews
  const { linearTeamSelection } = groups.linearTeamPicker
  const {
    activeLinearIssues,
    activeLinearIssueLoading,
    activeLinearIssueError,
    activeLinearIssueContextLabel,
    activeLinearIssuePage,
    activeLinearIssueLoadingTargetPage,
    activeLinearIssueCanRequestMore,
    activeLinearIssueLimit,
    displayedLinearIssues
  } = groups.activeLinearList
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
  // Each page is sorted where it is shown; sorting a list that still grows would reshuffle pages already read.
  const sortsAllPages =
    linearMode === 'in-orca' || (linearListLoadedWhole && !activeLinearIssueContextLabel)
  const orderedLinearIssues = useMemo(
    () =>
      sortsAllPages
        ? [...filteredLinearIssues].sort((a, b) => compareLinearIssues(a, b, linearOrderBy))
        : filteredLinearIssues,
    [filteredLinearIssues, sortsAllPages, linearOrderBy]
  )
  const loadedLinearIssuePages = Math.max(
    1,
    Math.ceil(orderedLinearIssues.length / LINEAR_ITEM_LIMIT)
  )
  const pendingUnloadedPage =
    activeLinearIssueLoadingTargetPage !== null &&
    activeLinearIssueLoadingTargetPage >= loadedLinearIssuePages
  const linearIssueTotalPages =
    orderedLinearIssues.length === 0
      ? 1
      : loadedLinearIssuePages +
        (pendingUnloadedPage || (activeLinearIssueCanRequestMore && !activeLinearIssueError)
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
    orderedLinearIssues.length === 0 && !activeLinearIssueError && activeLinearIssueCanRequestMore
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
      hasError: activeLinearIssueError !== null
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
    activeLinearIssueError,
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
  return {
    filteredLinearIssues,
    linearIssueTotalPages,
    visibleLinearIssuePage,
    pagedLinearIssues,
    showLinearIssuePagination,
    handleLinearIssuePageChange,
    showLinearEmptyFilteredLoadMore,
    handleLinearEmptyFilteredLoadMore
  }
}
