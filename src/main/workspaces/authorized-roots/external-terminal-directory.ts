import { isAbsolute } from 'node:path'
import { isRepoOnCatalogHost } from '#shared/execution-host/execution-host'
import { isFolderRepo } from '#shared/repository/repo-kind'
import {
  getRepoMainWorktreeId,
  repoCatalogCoversWorktree,
  splitWorktreeIdForFilesystem
} from '#shared/worktree/id'
import { permitStoreShellNetworkPaths } from '../../filesystem/access/shell-network-paths'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { statWithoutArchiveLock } from '../../filesystem/asar-transparent-fs'
import { resolveRegisteredWorktreePath } from './registered-worktree-roots-cache'
import { resolvePlainTerminalWorkspace } from '../execution-host/local-project-runtime-resolution'
import {
  isWslMoveCwdFenced,
  isWslMoveWorkspaceBlocked
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'

function localWorktreeDirectory(store: RuntimeStore, workspaceId: string): string | null {
  const parsed = splitWorktreeIdForFilesystem(workspaceId)
  if (!parsed) {
    return null
  }
  const repo = store.getRepoForHost(parsed.repoId, 'local')
  if (!repo || !isRepoOnCatalogHost(repo) || !repoCatalogCoversWorktree(repo, workspaceId)) {
    return null
  }
  const meta = store.peekWorktreeMetaForHost(workspaceId, 'local')
  if (
    meta?.isArchived ||
    (meta?.hostId && meta.hostId !== 'local') ||
    (!meta && workspaceId !== getRepoMainWorktreeId(repo))
  ) {
    return null
  }
  return meta?.taskFolderRoot || (isFolderRepo(repo) ? repo.path : parsed.worktreePath)
}

function localDirectory(store: RuntimeStore, workspaceId: string) {
  const folder = resolvePlainTerminalWorkspace(store, workspaceId)
  if (folder) {
    return folder.folderWorkspace?.isArchived ? null : { path: folder.path, folder: true }
  }
  const path = localWorktreeDirectory(store, workspaceId)
  return path ? { path, folder: false } : null
}

export function externalTerminalBlockedByMove(
  workspaceId: string,
  directory: string,
  store?: RuntimeStore
): boolean {
  return isWslMoveWorkspaceBlocked(store, workspaceId) || isWslMoveCwdFenced(directory)
}

export async function resolveExternalTerminalDirectory(
  store: RuntimeStore,
  workspaceId: string
): Promise<string | null> {
  const directory = localDirectory(store, workspaceId)
  if (
    !directory ||
    !isAbsolute(directory.path) ||
    externalTerminalBlockedByMove(workspaceId, directory.path, store) ||
    !(await permitStoreShellNetworkPaths(store, [directory.path]))[0]
  ) {
    return null
  }
  // A worktree ID embeds a path. Only open a root the local catalog actually registered.
  const path = directory.folder
    ? directory.path
    : await resolveRegisteredWorktreePath(directory.path, store)
  if (!(await statWithoutArchiveLock(path)).isDirectory()) {
    return null
  }
  // A move may have taken the workspace during network, registration or directory checks.
  return externalTerminalBlockedByMove(workspaceId, path, store) ||
    localDirectory(store, workspaceId)?.path !== directory.path
    ? null
    : path
}
