import type { RuntimeStore } from '../../../construction/runtime-store-contract'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../shared/execution-host/execution-host'
import { parseWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import { WORKTREE_ID_SEPARATOR } from '../../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

function nativeLocal(hostId: string, path: string): boolean {
  return hostId === LOCAL_EXECUTION_HOST_ID && parseWslUncPath(path) === null
}

/** Whether a workspace is registered only on this machine and outside WSL. Paired, SSH or WSL
 *  hosts, and a workspace the catalog doesn't know, do not count. */
export function isNativeLocalWorkspace(
  store:
    | Pick<RuntimeStore, 'getRepoRegistrations' | 'getFolderWorkspace' | 'getProjectGroups'>
    | null
    | undefined,
  worktreeId: string
): boolean {
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type === 'folder') {
    const folder = store?.getFolderWorkspace?.(scope.folderWorkspaceId)
    // The folder's own stamp, or the project group it inherits its host from, as folder routing reads it.
    const hostId = folder && getFolderWorkspaceHostId(folder, store?.getProjectGroups?.() ?? [])
    return !!folder && !!hostId && nativeLocal(hostId, folder.folderPath)
  }
  const separator = worktreeId.indexOf(WORKTREE_ID_SEPARATOR)
  const path = separator === -1 ? '' : worktreeId.slice(separator + WORKTREE_ID_SEPARATOR.length)
  const hosts = store?.getRepoRegistrations?.(getRepoIdFromWorktreeId(worktreeId)) ?? []
  return (
    path !== '' &&
    hosts.length > 0 &&
    hosts.every((repo) => nativeLocal(getRepoExecutionHostId(repo), path))
  )
}
