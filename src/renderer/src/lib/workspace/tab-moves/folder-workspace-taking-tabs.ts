import {
  findFolderWorkspaceOwner,
  getRuntimeEnvironmentIdForFolderWorkspace
} from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import type { AppState } from '@/store/types'
import {
  blocksFolderWorkspaceActivation,
  type FolderWorkspacePathStatus
} from '#shared/folder-workspaces/folder-workspace-path-status'
import type { WindowWorkspaceRef } from '#shared/window-ownership/window-claims'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'

/** Why a folder workspace would refuse to open, by the check its own activation makes; null when it opens. */
export function blockedFolderWorkspace(
  state: AppState,
  { workspaceKey, hostId }: WindowWorkspaceRef
): { status: FolderWorkspacePathStatus; folderPath: string } | null {
  const scope = parseWorkspaceKey(workspaceKey)
  if (scope?.type !== 'folder') {
    return null
  }
  const { folderWorkspaceId } = scope
  const status = state.getFreshFolderWorkspacePathStatus(
    { scope: 'folder-workspace', folderWorkspaceId },
    {
      runtimeEnvironmentId: getRuntimeEnvironmentIdForFolderWorkspace(
        state,
        folderWorkspaceId,
        hostId
      )
    }
  )
  return status && blocksFolderWorkspaceActivation(status)
    ? {
        status,
        folderPath: findFolderWorkspaceOwner(state, folderWorkspaceId, hostId)?.folderPath ?? ''
      }
    : null
}
