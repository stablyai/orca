import type { TaskPageGroups } from '../../task-page-groups'
import { useEffect, useMemo } from 'react'
import { filterLinearIssuesBySearchQuery } from '@/components/task-page/linear/issues/task-page-linear-in-orca-issues'
import { LINEAR_ISSUE_LIST_MAX } from '../../../../../../shared/linear/issue-read-limits'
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
  const { setLinearIssueLimit, appliedLinearSearch } = groups.linearIssueList
  const { linearMode } = groups.linearView
  const { selectedLinearProject, linearProjectTab, setLinearProjectIssueLimit } =
    groups.linearProject
  const { selectedLinearCustomView, setLinearCustomViewIssueLimit } = groups.linearCustomViews
  const { linearTeamSelection } = groups.linearTeamPicker
  const {
    activeLinearIssueError,
    activeLinearIssueContextLabel,
    activeLinearIssueCanRequestMore,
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
  const loadsWholeList = activeLinearIssueCanRequestMore && !activeLinearIssueError
  const setActiveLinearIssueLimit =
    selectedLinearProject && linearProjectTab === 'issues'
      ? setLinearProjectIssueLimit
      : selectedLinearCustomView?.model === 'issue'
        ? setLinearCustomViewIssueLimit
        : setLinearIssueLimit
  // Why: groups and counts are whole only when the list is, so one wider read follows the first rows.
  useEffect(() => {
    if (loadsWholeList) {
      setActiveLinearIssueLimit(LINEAR_ISSUE_LIST_MAX)
    }
  }, [loadsWholeList, setActiveLinearIssueLimit])
  return { filteredLinearIssues }
}
