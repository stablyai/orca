import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { BOTS_GROUP_READS_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { readBotGroups } from './bot-group-catalog-snapshot'
import { botHostHasCapability } from './bot-host-capability'

export const groupHostSettlesUnread = (hostId: ExecutionHostId): boolean =>
  botHostHasCapability(hostId, BOTS_GROUP_READS_RUNTIME_CAPABILITY, readRuntimeStatuses())

/** Whether this workspace is a group's home whose dot only its host clears, by what was read there. */
export function hostSettlesWorkspaceUnread(
  workspaceId: string,
  hostId: ExecutionHostId | null | undefined
): boolean {
  return readBotGroups().some(
    (group) =>
      folderWorkspaceKey(group.folderWorkspaceId) === workspaceId &&
      (!hostId || group.hostId === hostId) &&
      groupHostSettlesUnread(group.hostId)
  )
}
