import type {
  FolderWorkspacePathStatus,
  FolderWorkspacePathStatusRequest
} from '../../../../shared/folder-workspaces/folder-workspace-path-status'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { runtimeTargetForOwnerEnvironment } from '../../runtime/rpc/targets/runtime-client-target'

/** Stats a path on its owner host without touching the shared path-status cache. */
export async function readFolderWorkspacePathStatus(
  request: FolderWorkspacePathStatusRequest,
  runtimeEnvironmentId: string | null
): Promise<FolderWorkspacePathStatus> {
  const target = runtimeTargetForOwnerEnvironment(runtimeEnvironmentId)
  if (target.kind === 'local') {
    return window.api.folderWorkspaces.getPathStatus(request)
  }
  const { status } = await callRuntimeRpc<{ status: FolderWorkspacePathStatus }>(
    target,
    'folderWorkspace.getPathStatus',
    request,
    { timeoutMs: 15_000 }
  )
  return status
}
