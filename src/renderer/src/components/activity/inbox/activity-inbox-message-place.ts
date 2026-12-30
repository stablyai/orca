import {
  findNotificationWorkspaceLabels,
  workspaceNameOnHost
} from '@/attention/notification-workspace-labels'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { OwnerMessage } from '#shared/owner-messages/owner-message'

type PlaceState = Parameters<typeof workspaceNameOnHost>[0]

/** The workspace a message card names; null when the message's host lists no such row. */
export function messageWorkspacePlace(
  state: PlaceState,
  { worktreeId }: OwnerMessage,
  hostId: ExecutionHostId
): string | null {
  if (!worktreeId) {
    return null
  }
  if (hostId !== LOCAL_EXECUTION_HOST_ID) {
    return workspaceNameOnHost(state, worktreeId, hostId) ?? null
  }
  const { repoLabel, worktreeLabel } = findNotificationWorkspaceLabels(state, worktreeId)
  if (!worktreeLabel) {
    return null
  }
  return repoLabel && repoLabel !== worktreeLabel
    ? `${repoLabel} · ${worktreeLabel}`
    : worktreeLabel
}
