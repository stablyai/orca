import { useMemo, useState } from 'react'
import type { LinearIssueAttributeFilter } from '#shared/linear/issue-attribute-filter'
import type { LinearTeam } from '#shared/linear/workspace-types'
import type { TaskPageGroups } from '../../task-page-groups'
import type { LinearReadScope } from '@/store/slices/linear/linear-slice-scope'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import {
  hostListsLinearIssuesByTeam,
  linearTeamIdsForHost,
  storedLinearTeamSelection
} from '@/store/slices/linear/linear-team-choice'
import { LINEAR_ITEM_LIMIT } from '../../task-page-source-context'
import { reconcileLinearTeamSelection } from './task-page-linear-team-selection'
import { useAllTeamsLinearList } from './use-all-teams-linear-list'

/** The ticked teams, with the paging of the issue list that is read for them. */
export function useTaskPageLinearTeamList(
  groups: Pick<TaskPageGroups, 'taskPage' | 'accountScope' | 'linearTeams'>,
  scope: LinearReadScope,
  attributeFilter: LinearIssueAttributeFilter,
  listsIssues: boolean
) {
  const [linearIssueLimit, setLinearIssueLimit] = useState(LINEAR_ITEM_LIMIT)
  const [linearIssuePage, setLinearIssuePage] = useState(0)
  const [linearIssueLoadingTargetPage, setLinearIssueLoadingTargetPage] = useState<number | null>(
    null
  )
  // Memoize normalized selection because its render-time reconcile would otherwise rerun on every render.
  const rawLinearTeamSelection = groups.taskPage.settings?.defaultLinearTeamSelection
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
  const [settledTeamInputs, setSettledTeamInputs] = useState<{
    teamIds: string
    selection: string[] | null
  } | null>(null)
  // Settled in this same render, so paging never compares new teams with the old choice.
  const settleLinearTeamSelection = (teams: LinearTeam[]): ReadonlySet<string> => {
    const teamIds = teams.map((team) => team.id).join('\n')
    if (
      teams.length === 0 ||
      (settledTeamInputs?.teamIds === teamIds &&
        settledTeamInputs.selection === defaultLinearTeamSelection)
    ) {
      return linearTeamSelection
    }
    const settled = reconcileLinearTeamSelection(teams, defaultLinearTeamSelection)
    setSettledTeamInputs({ teamIds, selection: defaultLinearTeamSelection })
    setLinearTeamSelection(settled)
    return settled
  }
  const { availableTeams } = groups.linearTeams
  const settledTeamSelection = settleLinearTeamSelection(availableTeams)
  const { extent: allTeamsListExtent, issues: allTeamsIssues } = useAllTeamsLinearList(
    scope,
    groups.accountScope.selectedLinearWorkspaceId,
    attributeFilter
  )
  const { target } = scope
  const hostListsByTeam = useRuntimeHostStatusViewSelector(
    target.kind === 'environment' ? target.environmentId : null,
    (entry) => hostListsLinearIssuesByTeam(target, entry)
  )
  const linearSearchTeamKey = linearTeamIdsForHost(availableTeams, settledTeamSelection)?.join()
  const tickedTeamKey = listsIssues ? linearSearchTeamKey : undefined
  // The list view already filters by team, so only a truncated list needs a read of its own.
  const linearTeamKey =
    hostListsByTeam && allTeamsListExtent === 'truncated' ? tickedTeamKey : undefined
  // Rows already loaded for the ticked teams stay up until, or unless, their own read lands.
  const linearTeamSeedIssues = useMemo(() => {
    const teamIds = new Set(linearTeamKey?.split(','))
    return allTeamsIssues.filter((issue) => teamIds.has(issue.team.id))
  }, [allTeamsIssues, linearTeamKey])
  const [pagedLinearTeamKey, setPagedLinearTeamKey] = useState(linearTeamKey)
  // Reset in render: an effect would first read the new teams at the old limit.
  if (pagedLinearTeamKey !== linearTeamKey) {
    setPagedLinearTeamKey(linearTeamKey)
    setLinearIssueLimit(LINEAR_ITEM_LIMIT)
    setLinearIssuePage(0)
    setLinearIssueLoadingTargetPage(null)
  }
  const linearListLoadedWhole =
    tickedTeamKey !== undefined && typeof allTeamsListExtent === 'number'
  // A lower limit would cut a list that is already loaded in full.
  if (linearListLoadedWhole && linearIssueLimit !== allTeamsListExtent) {
    setLinearIssueLimit(allTeamsListExtent)
  }
  return {
    linearTeamChoice: {
      defaultLinearTeamSelection,
      linearTeamSelection: settledTeamSelection,
      setLinearTeamSelection,
      settleLinearTeamSelection
    },
    linearTeamSeedIssues,
    linearTeamPaging: {
      linearTeamKey,
      linearListLoadedWhole,
      // A search has no second page, so it names the ticked teams from the start.
      linearSearchTeamKey,
      linearIssueLimit,
      setLinearIssueLimit,
      linearIssuePage,
      setLinearIssuePage,
      linearIssueLoadingTargetPage,
      setLinearIssueLoadingTargetPage
    }
  }
}
