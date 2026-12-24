import { isLinearUuid } from '../../../../shared/linear/uuid'
import { linearError } from '../../../linear/issues/context/linear-access-errors'
import {
  getViewerForWorkspaceOrThrow as getLinearViewerForWorkspaceOrThrow,
  getTeamMembersOrThrow as getLinearTeamMembersOrThrow
} from '../../../linear/teams/linear-team-queries'
import { mapLinearReadFailure } from './linear-read-failure'

export async function resolveLinearAssignee(
  input: string,
  teamId: string,
  workspaceId: string,
  signal?: AbortSignal
): Promise<string> {
  signal?.throwIfAborted()
  if (input.toLowerCase() === 'me') {
    return (await getLinearViewerForWrite(workspaceId, signal)).id
  }
  // Keep the existing direct-id fast path; avoid a paginated member scan.
  if (isLinearUuid(input)) {
    return input
  }
  let members: Awaited<ReturnType<typeof getLinearTeamMembersOrThrow>>
  try {
    members = await getLinearTeamMembersOrThrow(teamId, workspaceId, signal)
  } catch (error) {
    throw mapLinearReadFailure(error)
  }
  const normalized = input.toLowerCase()
  const matches = members.filter(
    (member) =>
      member.id.toLowerCase() === normalized ||
      member.displayName.toLowerCase() === normalized ||
      member.name?.toLowerCase() === normalized ||
      member.email?.toLowerCase() === normalized
  )
  if (matches.length === 1) {
    return matches[0].id
  }
  throw linearError(
    'linear_invalid_assignee',
    matches.length === 0
      ? `No team member exactly matched "${input}".`
      : `Multiple team members exactly matched "${input}".`
  )
}

export async function getLinearViewerForWrite(
  workspaceId: string,
  signal?: AbortSignal
): Promise<{ id: string; displayName?: string | null; avatarUrl?: string | null }> {
  signal?.throwIfAborted()
  try {
    return await getLinearViewerForWorkspaceOrThrow(workspaceId, signal)
  } catch (error) {
    throw mapLinearReadFailure(error)
  }
}
