import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { FolderWorkspacePathStatusRequest } from '../../../../../../shared/folder-workspaces/folder-workspace-path-status'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceHostId } from '../../../../../../shared/folder-workspaces/folder-workspace-host-id'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import { catalogOwnsHost } from '@/store/project-groups/project-group-owner-routing'

export type RoutedRequest = {
  request: FolderWorkspacePathStatusRequest
  options: { runtimeEnvironmentId: string | null }
}

export function folderPathStatusRequestForRow(
  row: FolderWorkspace | ProjectGroup,
  groupsById: ReadonlyMap<string, readonly ProjectGroup[]>
): RoutedRequest | null {
  if ('folderPath' in row) {
    const groups = groupsById.get(row.projectGroupId) ?? []
    const host = parseExecutionHostId(getFolderWorkspaceHostId(row, groups))
    // A stamped folder owns its path even while its group is loading.
    if (!parseExecutionHostId(row.executionHostId) && !row.connectionId) {
      const owner = host?.kind === 'runtime' ? host.id : LOCAL_EXECUTION_HOST_ID
      if (!groups.some((group) => catalogOwnsHost(owner, getRepoExecutionHostId(group)))) {
        return null
      }
    }
    return {
      request: { scope: 'folder-workspace', folderWorkspaceId: row.id },
      options: { runtimeEnvironmentId: host?.kind === 'runtime' ? host.environmentId : null }
    }
  }
  const host = parseExecutionHostId(getRepoExecutionHostId(row))
  return {
    request: { scope: 'project-group', projectGroupId: row.id },
    options: { runtimeEnvironmentId: host?.kind === 'runtime' ? host.environmentId : null }
  }
}
