import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { callHostRoute } from '@/runtime/rpc/calls/host-route-call'
import { hostRouteForAuthority } from '@/runtime/rpc/targets/runtime-client-target'
import { hasRuntimeRpcErrorCode } from '../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'

// Why a read: an empty folder update would bump updatedAt and schedule a catalog save.
export async function readFolderFromHost(
  folderWorkspaceId: string,
  runtimeEnvironmentId: string | null
): Promise<FolderWorkspace | null> {
  if (!runtimeEnvironmentId) {
    return window.api.folderWorkspaces.get({ folderWorkspaceId })
  }
  // Why local: the folder's catalog row lives on the server even when it names an SSH target.
  const route = hostRouteForAuthority({
    endpoint: { kind: 'environment', environmentId: runtimeEnvironmentId },
    at: 'local'
  })
  try {
    return (
      await callHostRoute<{ folderWorkspace: FolderWorkspace | null }>(
        route,
        'folderWorkspace.show',
        { folderWorkspaceId },
        { timeoutMs: 15_000 }
      )
    ).folderWorkspace
  } catch (error) {
    if (!hasRuntimeRpcErrorCode(error, 'method_not_found')) {
      throw error
    }
  }
  // Older servers can only list the whole catalog.
  const { folderWorkspaces } = await callHostRoute<{ folderWorkspaces: FolderWorkspace[] }>(
    route,
    'folderWorkspace.list',
    undefined,
    { timeoutMs: 15_000 }
  )
  return folderWorkspaces.find((row) => row.id === folderWorkspaceId) ?? null
}
