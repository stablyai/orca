import type { AppState } from '@/store/types'
import { runtimeEnvironmentIdForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { getFolderWorkspaceConnectionId } from '@/lib/workspace/ownership/folder-workspace-connection'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

/** Extra emulator panes need this desktop to run the workspace. A local RPC transport alone is not
 *  proof: direct SSH workspaces route through this app too. Unresolved ownership counts as not here. */
export function isEmulatorPaneOwnedHere(state: AppState, worktreeId: string): boolean {
  if (getResolvedExecutionHostIdForWorktree(state, worktreeId) !== LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  const key = parseWorkspaceKey(worktreeId)
  if (
    key?.type === 'folder' &&
    getFolderWorkspaceConnectionId(state, key.folderWorkspaceId) !== null
  ) {
    return false
  }
  const owner = runtimeEnvironmentIdForWorkspaceOwner(state, { workspaceId: worktreeId })
  return (
    owner.kind === 'resolved' &&
    runtimeTargetForOwnerEnvironment(owner.environmentId).kind === 'local'
  )
}
