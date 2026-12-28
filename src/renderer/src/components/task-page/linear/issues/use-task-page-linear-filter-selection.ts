import type { TaskPageGroups } from '../../task-page-groups'
import { useMemo, useCallback, useEffect } from 'react'
import { resolveLinearIssueAttributeFilterPrimaryTeam } from '@/components/task-page/linear/filters/linear-issue-attribute-filter-primary-team'
import {
  type LinearIssueAttributeFilter,
  linearIssueAttributeFilterSignature
} from '../../../../../../shared/linear/issue-attribute-filter'
import { setLinearWorkspaceIssueFilter } from '../../../../../../shared/linear/issue-view-resume-state'
import { LINEAR_ITEM_LIMIT } from '../../task-page-source-context'
import {
  type LinearPrimaryTeamObservation,
  shouldClearTeamDerivedFacets,
  teamDerivedFacetsForPrimaryTeamChange,
  isLinearIssueSearchActive
} from '@/components/task-page/linear/issues/task-page-linear-issue-request'
export function useTaskPageLinearFilterSelection(
  groups: Pick<
    TaskPageGroups,
    | 'linearIssueList'
    | 'linearFilterState'
    | 'linearView'
    | 'linearTeams'
    | 'linearTeamPicker'
    | 'activeLinearList'
  >
) {
  const {
    setLinearIssueLimit,
    setLinearIssuePage,
    setLinearIssueLoadingTargetPage,
    linearSearchInput,
    appliedLinearSearch
  } = groups.linearIssueList
  const {
    setLinearIssueFiltersByWorkspaceId,
    linearAttributeFilterWorkspaceId,
    linearAttributeFilter,
    linearPrimaryTeamRef
  } = groups.linearFilterState
  const { linearMode } = groups.linearView
  const { availableTeams } = groups.linearTeams
  const { linearTeamSelection, linearTeamOptions } = groups.linearTeamPicker
  const { activeLinearIssueContextLabel } = groups.activeLinearList
  const linearAttributePrimaryTeam = useMemo(
    () =>
      resolveLinearIssueAttributeFilterPrimaryTeam({
        selectedTeamIds: [...linearTeamSelection],
        availableTeams: linearTeamOptions
      }),
    [linearTeamOptions, linearTeamSelection]
  )
  const applyLinearAttributeFilter = useCallback(
    (next: LinearIssueAttributeFilter) => {
      if (linearAttributeFilterWorkspaceId) {
        setLinearIssueFiltersByWorkspaceId((previous) =>
          setLinearWorkspaceIssueFilter(previous, linearAttributeFilterWorkspaceId, next)
        )
      }
      setLinearIssueLimit(LINEAR_ITEM_LIMIT)
      setLinearIssuePage(0)
      setLinearIssueLoadingTargetPage(null)
    },
    [
      linearAttributeFilterWorkspaceId,
      setLinearIssuePage,
      setLinearIssueFiltersByWorkspaceId,
      setLinearIssueLoadingTargetPage,
      setLinearIssueLimit
    ]
  )
  useEffect(() => {
    const nextTeamId = availableTeams.length > 0 ? (linearAttributePrimaryTeam?.id ?? null) : null
    if (!nextTeamId) {
      return
    }
    const previous = linearPrimaryTeamRef.current
    const next: LinearPrimaryTeamObservation = {
      workspaceId: linearAttributeFilterWorkspaceId,
      teamId: nextTeamId
    }
    linearPrimaryTeamRef.current = next
    if (
      !shouldClearTeamDerivedFacets({
        previous,
        next
      })
    ) {
      return
    }
    // Why: team-scoped facets; clearing them is a filter change, so reset limit/page via applyLinearAttributeFilter, not a bare set.
    const cleared = teamDerivedFacetsForPrimaryTeamChange(linearAttributeFilter)
    if (
      linearIssueAttributeFilterSignature(linearAttributeFilter) ===
      linearIssueAttributeFilterSignature(cleared)
    ) {
      return
    }
    applyLinearAttributeFilter(cleared)
  }, [
    applyLinearAttributeFilter,
    availableTeams.length,
    linearAttributeFilter,
    linearAttributeFilterWorkspaceId,
    linearAttributePrimaryTeam?.id,
    linearPrimaryTeamRef
  ])
  const linearSearchActive = isLinearIssueSearchActive(linearSearchInput, appliedLinearSearch)
  const showLinearAttributeFilters =
    linearMode === 'issues' && !activeLinearIssueContextLabel && !linearSearchActive

  return {
    linearAttributePrimaryTeam,
    applyLinearAttributeFilter,
    linearSearchActive,
    showLinearAttributeFilters
  }
}
