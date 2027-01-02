import { lstat, stat } from 'node:fs/promises'
import { isAbsolute, join, parse, resolve } from 'node:path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'
import { stripWin32LongPathPrefix } from '#shared/file-access/windows-path-access'
import { isGitRepoKind } from '#shared/repository/repo-kind'
import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import {
  aiVaultPriorWorktreePaths,
  historyPathClaimed,
  sessionHistoryPathKey
} from '#shared/ai-vault/scanning/ai-vault-prior-worktree-paths'
import { registeredSessionRoots } from '../../../persistence/loading-store/worktree-metadata/session-history-claimed-paths'
import { readAllWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import { isWslBackedPath } from '../../../wsl/filesystem/wsl-mapped-drive-last-known'
import type { RuntimeParts } from '../../parts/runtime-part-list'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'

export async function linkManagedWorktreeHistory(
  { catalog, host, events }: RuntimeParts,
  selector: string,
  fromPath: string
) {
  const worktree = await catalog.resolveGitWorktreeSelector(selector, LOCAL_EXECUTION_HOST_ID)
  await linkWorktreeHistoryPath(host.requireStore(), worktree, fromPath)
  catalog.invalidateResolvedWorktreeCache()
  events.notifyWorktreesChanged(worktree.repoId)
  return catalog.showManagedWorktree(`id:${worktree.id}`, LOCAL_EXECUTION_HOST_ID)
}

async function linkWorktreeHistoryPath(
  store: RuntimeStore,
  worktree: ResolvedWorktree,
  fromPath: string
): Promise<void> {
  const hostId = worktree.identity?.executionHostId ?? worktree.hostId ?? LOCAL_EXECUTION_HOST_ID
  const repo = store.getRepoForHost?.(worktree.repoId, hostId)
  if (
    hostId !== LOCAL_EXECUTION_HOST_ID ||
    !repo ||
    !isGitRepoKind(repo) ||
    isWslBackedPath(worktree.path) ||
    worktree.isArchived ||
    worktree.git.isBare ||
    worktree.git.removing
  ) {
    throw new Error('Choose an active Git worktree on this host’s native filesystem.')
  }
  const nativePath =
    process.platform === 'win32'
      ? stripWin32LongPathPrefix(fromPath.replaceAll('/', '\\'))
      : fromPath
  if (
    nativePath !== nativePath.trim() ||
    !isAbsolute(nativePath) ||
    (process.platform === 'win32' &&
      (!isWindowsAbsolutePathLike(nativePath) ||
        nativePath.startsWith('\\\\?\\') ||
        nativePath.startsWith('\\\\.\\')))
  ) {
    throw new Error('The former worktree folder must be an absolute native path on this host.')
  }

  const formerPath = resolve(nativePath)
  const formerKey = sessionHistoryPathKey(formerPath)
  if (
    isWslBackedPath(formerPath) ||
    formerPath === parse(formerPath).root ||
    formerKey === sessionHistoryPathKey(worktree.path)
  ) {
    throw new Error('Choose a former native checkout folder distinct from the current folder.')
  }

  await stat(join(worktree.path, '.git'))
  const existing = await lstat(formerPath).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  })
  if (existing) {
    throw new Error('The former worktree folder still exists.')
  }
  if (!store.runDurableMutation) {
    throw new Error('The current profile cannot save history links.')
  }

  // A thrown mutation freezes profile writes, so report validation failures after admission.
  const refusal = await store.runDurableMutation<string | undefined>(() => {
    const metadata = readAllWorktreeMetaForHost(store, hostId)
    const current = metadata[worktree.id]
    if (!current || current.isArchived || current.instanceId !== worktree.instanceId) {
      return {
        value: 'The worktree changed while checking the former folder. Try again.',
        persist: false
      }
    }
    const repos = store.getRepos()
    const roots = registeredSessionRoots({
      executionHostId: hostId,
      repos: repos.filter((other) => getRepoExecutionHostId(other) === hostId),
      projectHostSetups:
        store.getProjectHostSetups?.().filter((setup) => setup.hostId === hostId) ?? [],
      worktreeMeta: metadata,
      readFolderHostState: () => ({
        repos,
        folderWorkspaces: store.getFolderWorkspaces?.() ?? [],
        projectGroups: store.getProjectGroups?.() ?? []
      })
    })
    if (historyPathClaimed(roots, formerPath)) {
      return { value: 'Another workspace already records the former folder.', persist: false }
    }
    const matches = (path: string) => sessionHistoryPathKey(path) === formerKey
    const overlaps = (path: string) => {
      const key = sessionHistoryPathKey(path)
      return key === formerKey || key.startsWith(`${formerKey}/`) || formerKey.startsWith(`${key}/`)
    }
    for (const [id, meta] of Object.entries(metadata)) {
      if (
        id !== worktree.id &&
        aiVaultPriorWorktreePaths({ ...meta, repoId: getRepoIdFromWorktreeId(id) }).some(overlaps)
      ) {
        return {
          value: 'Another workspace already links history from the former folder.',
          persist: false
        }
      }
    }
    if (aiVaultPriorWorktreePaths({ ...current, repoId: worktree.repoId }).some(matches)) {
      return { value: undefined, persist: false }
    }
    const target = hostWorktreeTarget({ id: worktree.id, hostId })
    const linkedSessionPaths = [...(current.linkedSessionPaths ?? []), formerPath]
    const saved = store.setWorktreeMeta(target, { linkedSessionPaths })
    return {
      value: undefined,
      rollbackOnIndeterminate: true,
      rollback: () => {
        const latest = store.getWorktreeMetaForHost?.(worktree.id, hostId)
        if (
          latest &&
          latest.instanceId === current.instanceId &&
          latest.linkedSessionPaths === saved.linkedSessionPaths
        ) {
          store.setWorktreeMeta(target, { linkedSessionPaths: current.linkedSessionPaths })
        }
      }
    }
  })
  if (refusal) {
    throw new Error(refusal)
  }
}
