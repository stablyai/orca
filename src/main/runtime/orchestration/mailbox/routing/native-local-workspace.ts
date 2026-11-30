import type { RuntimeStore } from '../../../construction/runtime-store-contract'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../shared/execution-host/execution-host'
import { parseWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import { WORKTREE_ID_SEPARATOR } from '../../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

type HostStamp = { connectionId?: string | null; executionHostId?: string | null }

function nativeLocal(host: HostStamp, path: string): boolean {
  return getRepoExecutionHostId(host) === LOCAL_EXECUTION_HOST_ID && parseWslUncPath(path) === null
}

/** Whether a workspace is registered only on this machine and outside WSL. Paired, SSH or WSL
 *  hosts, and a workspace the catalog doesn't know, do not count. */
export function isNativeLocalWorkspace(
  store: Pick<RuntimeStore, 'getRepoRegistrations' | 'getFolderWorkspace'> | null | undefined,
  worktreeId: string
): boolean {
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type === 'folder') {
    const folder = store?.getFolderWorkspace?.(scope.folderWorkspaceId)
    return !!folder && nativeLocal(folder, folder.folderPath)
  }
  const separator = worktreeId.indexOf(WORKTREE_ID_SEPARATOR)
  const path = separator === -1 ? '' : worktreeId.slice(separator + WORKTREE_ID_SEPARATOR.length)
  const hosts = store?.getRepoRegistrations?.(getRepoIdFromWorktreeId(worktreeId)) ?? []
  return path !== '' && hosts.length > 0 && hosts.every((repo) => nativeLocal(repo, path))
}
