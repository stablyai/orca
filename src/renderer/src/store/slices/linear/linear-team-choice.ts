import { LINEAR_ISSUE_LIST_MAX_TEAM_IDS } from '#shared/linear/issue-attribute-filter'
import { LINEAR_ISSUE_LIST_MAX } from '#shared/linear/issue-read-limits'
import type { LinearIssue } from '#shared/linear/issue-types'
import type { LinearCollectionResult, LinearTeam } from '#shared/linear/workspace-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '#shared/remote-runtime/host-status/runtime-host-status'
import { LINEAR_ISSUE_LIST_TEAM_FILTER_RUNTIME_CAPABILITY } from '#shared/work-items/task-source-runtime-capabilities'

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

/** Older hosts refuse a list read that names teams, so an unknown host counts as older. */
export function hostListsLinearIssuesByTeam(
  target: RuntimeClientTarget,
  entry: RuntimeEnvironmentStatus | undefined
): boolean {
  return (
    target.kind === 'local' ||
    (!isRuntimeHostContactRevoked(entry) &&
      lastVerifiedRuntimeStatus(entry)?.capabilities?.includes(
        LINEAR_ISSUE_LIST_TEAM_FILTER_RUNTIME_CAPABILITY
      ) === true)
  )
}

/** The limit at which a list holds every issue, or null when it is not known whether any does. */
export type LinearListExtent = number | 'truncated' | null

export function linearListExtent(
  pageSize: number,
  listAt: (limit: number) => LinearCollectionResult<LinearIssue> | null | undefined,
  known: LinearListExtent = null
): LinearListExtent {
  let truncated = false
  for (let limit = pageSize; limit <= LINEAR_ISSUE_LIST_MAX; limit += pageSize) {
    const list = listAt(limit)
    if (list?.hasMore === false && !list.errors?.length) {
      return limit
    }
    truncated ||= Boolean(list?.hasMore)
  }
  // A shorter truncated list does not disprove a longer complete one.
  const stillComplete = typeof known === 'number' && !listAt(known)?.hasMore
  return truncated && !stillComplete ? 'truncated' : known
}
