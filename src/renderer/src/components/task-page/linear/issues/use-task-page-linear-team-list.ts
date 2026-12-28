import { useMemo, useState } from 'react'
import type { LinearIssueAttributeFilter } from '#shared/linear/issue-attribute-filter'
import type { TaskPageGroups } from '../../task-page-groups'
import type { LinearReadScope } from '@/store/slices/linear/linear-slice-scope'
import { rowLessSourceTarget } from '@/runtime/hosts/selection/default-creation-host'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import {
  hostListsLinearIssuesByTeam,
  linearTeamIdsForHost,
  storedLinearTeamSelection
} from '@/store/slices/linear/linear-team-choice'
import { LINEAR_ITEM_LIMIT } from '../../task-page-source-context'
import { useAllTeamsLinearListExtent } from './use-all-teams-linear-list-extent'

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
  const allTeamsListExtent = useAllTeamsLinearListExtent(
    scope,
    groups.accountScope.selectedLinearWorkspaceId,
    attributeFilter
  )
  const target = rowLessSourceTarget(scope.settings)
  const hostListsByTeam = useRuntimeHostStatusViewSelector(
    target.kind === 'environment' ? target.environmentId : null,
    (entry) => hostListsLinearIssuesByTeam(target, entry)
  )
  const tickedTeamIds = listsIssues
    ? linearTeamIdsForHost(groups.linearTeams.availableTeams, linearTeamSelection)
    : undefined
  // The list view already filters by team, so only a truncated list needs a read of its own.
  const linearTeamKey =
    hostListsByTeam && allTeamsListExtent === 'truncated' ? tickedTeamIds?.join() : undefined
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
    tickedTeamIds &&
    typeof allTeamsListExtent === 'number' &&
    linearIssueLimit !== allTeamsListExtent
  ) {
    setLinearIssueLimit(allTeamsListExtent)
  }
  return {
    linearTeamChoice: { defaultLinearTeamSelection, linearTeamSelection, setLinearTeamSelection },
    linearTeamPaging: {
      linearTeamKey,
      linearIssueLimit,
      setLinearIssueLimit,
      linearIssuePage,
      setLinearIssuePage,
      linearIssueLoadingTargetPage,
      setLinearIssueLoadingTargetPage
    }
  }
}
