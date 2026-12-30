import type { LinearTeam } from '../../../../../../shared/linear/workspace-types'
import { storedLinearTeamSelection } from '@/store/slices/linear/linear-team-choice'

// Why `unknown`: this is the crash site, so it must hold for the raw setting too.
export function reconcileLinearTeamSelection(
  availableTeams: LinearTeam[],
  storedSelection: unknown
): ReadonlySet<string> {
  const availableIds = availableTeams.map((team) => team.id)
  if (availableIds.length === 0) {
    return new Set()
  }

  const availableIdSet = new Set(availableIds)
  const validStoredSelection = (storedLinearTeamSelection(storedSelection) ?? []).filter((id) =>
    availableIdSet.has(id)
  )
  if (validStoredSelection.length > 0) {
    return new Set(validStoredSelection)
  }

  return new Set(availableIds)
}
