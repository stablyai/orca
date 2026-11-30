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
import { resolveWslSessionContext } from '../../../../daemon/pty-subprocess/wsl-session-context'
import {
  resolvePlainTerminalPtyOptions,
  resolvePlainTerminalWorkspace
} from '../../../../workspaces/execution-host/local-project-runtime-resolution'

/** Whether this workspace's plain terminals start in WSL, as their spawn's WSL hold resolves it. */
function terminalsRunInWsl(
  store: RuntimeStore,
  worktreeId: string,
  path: string,
  tabId: string | undefined
): boolean {
  try {
    const workspace = resolvePlainTerminalWorkspace(store, worktreeId)
    const options = resolvePlainTerminalPtyOptions(
      store,
      store.getSettings(),
      worktreeId,
      undefined,
      workspace,
      tabId
    )
    return resolveWslSessionContext({ cwd: path, ...options }) !== undefined
  } catch {
    // A runtime that needs repair, or a folder routing can't place, proves nothing local.
    return true
  }
}

function nativeLocal(hostId: string, path: string): boolean {
  return hostId === LOCAL_EXECUTION_HOST_ID && parseWslUncPath(path) === null
}

/** Whether a workspace is registered only on this machine and outside WSL. Paired, SSH or WSL
 *  hosts, and a workspace the catalog doesn't know, do not count. */
export function isNativeLocalWorkspace(
  store: RuntimeStore | null | undefined,
  worktreeId: string,
  tabId?: string
): boolean {
  return (
    !!store &&
    isRegisteredHere(store, worktreeId) &&
    !terminalsRunInWsl(store, worktreeId, workspacePath(store, worktreeId), tabId)
  )
}

function workspacePath(store: RuntimeStore, worktreeId: string): string {
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type === 'folder') {
    return store.getFolderWorkspace?.(scope.folderWorkspaceId)?.folderPath ?? ''
  }
  const separator = worktreeId.indexOf(WORKTREE_ID_SEPARATOR)
  return separator === -1 ? '' : worktreeId.slice(separator + WORKTREE_ID_SEPARATOR.length)
}

function isRegisteredHere(store: RuntimeStore, worktreeId: string): boolean {
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type === 'folder') {
    const folder = store.getFolderWorkspace?.(scope.folderWorkspaceId)
    // The folder's own stamp, or the project group it inherits its host from, as folder routing reads it.
    const hostId = folder && getFolderWorkspaceHostId(folder, store.getProjectGroups?.() ?? [])
    return !!folder && !!hostId && nativeLocal(hostId, folder.folderPath)
  }
  const path = workspacePath(store, worktreeId)
  const hosts = store.getRepoRegistrations?.(getRepoIdFromWorktreeId(worktreeId)) ?? []
  return (
    path !== '' &&
    hosts.length > 0 &&
    hosts.every((repo) => nativeLocal(getRepoExecutionHostId(repo), path))
  )
}
