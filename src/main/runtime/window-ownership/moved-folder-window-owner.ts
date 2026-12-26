import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { getWorktreeIdFromHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import { wslMoveHostDistro } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { defaultWslOrcadEnvironmentId } from '../../wsl/orcad/wsl-orcad-environment-id'

export function ownerWindowOf(
  owners: ReadonlyMap<WorkspaceIdentity, string>,
  ws: WorkspaceIdentity
): string {
  const owner = owners.size > 0 ? owners.get(movedFolderHostWorkspace(ws) ?? ws) : undefined
  return owner ?? MAIN_WINDOW_KEY
}

/** The host's workspace for this computer's copy of a moved folder: its kept chats draw in the window that has the folder. */
function movedFolderHostWorkspace(ws: WorkspaceIdentity): WorkspaceIdentity | null {
  if (!ws.startsWith('local|')) {
    return null
  }
  const workspaceKey = getWorktreeIdFromHostIdentity(ws)
  const scope = parseWorkspaceKey(workspaceKey)
  const distro =
    scope?.type === 'folder'
      ? wslMoveHostDistro({ folderWorkspaceId: scope.folderWorkspaceId })
      : null
  return distro
    ? workspaceIdentityOf(
        toRuntimeExecutionHostId(defaultWslOrcadEnvironmentId(distro)),
        workspaceKey
      )
    : null
}
