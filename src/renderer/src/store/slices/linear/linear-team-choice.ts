import { LINEAR_ISSUE_LIST_MAX_TEAM_IDS } from '#shared/linear/issue-attribute-filter'
import type { LinearIssue } from '#shared/linear/issue-types'
import type { LinearCollectionResult, LinearTeam } from '#shared/linear/workspace-types'

// Treat malformed persisted selections as sticky-all; unvalidated strings previously crashed array filtering.
export function storedLinearTeamSelection(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null
  }
  return value.filter((id): id is string => typeof id === 'string')
}

/** Undefined unless some, but not all, of the known teams are ticked. */
export function linearTeamIdsForHost(
  knownTeams: readonly LinearTeam[],
  ticked: ReadonlySet<string>
): string[] | undefined {
  const teamIds = knownTeams.flatMap((team) => (ticked.has(team.id) ? [team.id] : []))
  return teamIds.length === 0 ||
    teamIds.length === knownTeams.length ||
    teamIds.length > LINEAR_ISSUE_LIST_MAX_TEAM_IDS
    ? undefined
    : teamIds.sort()
}

/** Whether a cached list holds every issue; null when it cannot tell (never read, or a workspace failed). */
export function linearListCompleteness(
  list: LinearCollectionResult<LinearIssue> | null | undefined
): boolean | null {
  if (list?.hasMore) {
    return false
  }
  return list?.hasMore === false && !list.errors?.length ? true : null
}
