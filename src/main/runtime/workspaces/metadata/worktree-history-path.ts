import { lstat, stat } from 'node:fs/promises'
import { isAbsolute, join, parse, resolve } from 'node:path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison
} from '../../../../shared/file-access/cross-platform-path'
import { isGitRepoKind } from '../../../../shared/repository/repo-kind'
import { windowsDriveSeparatorKey } from '../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { composeWorktreeId, splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { readAllWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import { isWslBackedPath } from '../../../wsl/filesystem/wsl-mapped-drive-last-known'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'

export async function linkWorktreeHistoryPath(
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
  if (
    fromPath !== fromPath.trim() ||
    !isAbsolute(fromPath) ||
    (process.platform === 'win32' && !isWindowsAbsolutePathLike(fromPath)) ||
    isWslBackedPath(fromPath)
  ) {
    throw new Error('The former worktree folder must be an absolute native path on this host.')
  }

  const formerPath = resolve(fromPath)
  const formerId = composeWorktreeId(worktree.repoId, formerPath)
  const formerKey = normalizeRuntimePathForComparison(formerPath)
  if (
    formerPath === parse(formerPath).root ||
    formerKey === normalizeRuntimePathForComparison(worktree.path) ||
    splitWorktreeIdForFilesystem(formerId)?.worktreePath !== formerPath
  ) {
    throw new Error('Choose a former worktree folder distinct from the current folder.')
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

  const matchesFormerPath = (id: string): boolean => {
    const path = splitWorktreeIdForFilesystem(id)?.worktreePath
    return path !== undefined && normalizeRuntimePathForComparison(path) === formerKey
  }
  const metadata = readAllWorktreeMetaForHost(store, hostId)
  const current = metadata[worktree.id]
  if (!current || current.isArchived || current.instanceId !== worktree.instanceId) {
    throw new Error('The worktree changed while checking the former folder. Try again.')
  }
  if (
    store
      .getRepos()
      .some(
        (other) =>
          getRepoExecutionHostId(other) === hostId &&
          normalizeRuntimePathForComparison(other.path) === formerKey
      ) ||
    store
      .getProjectHostSetups?.()
      .some(
        (setup) =>
          setup.hostId === hostId && normalizeRuntimePathForComparison(setup.path) === formerKey
      ) ||
    Object.entries(metadata).some(
      ([id, meta]) =>
        id !== worktree.id &&
        (matchesFormerPath(id) || meta.priorWorktreeIds?.some(matchesFormerPath))
    )
  ) {
    throw new Error('Another worktree already records the former folder.')
  }

  const prior = current.priorWorktreeIds ?? []
  if (!prior.some(matchesFormerPath)) {
    store.setWorktreeMeta(hostWorktreeTarget({ id: worktree.id, hostId }), {
      priorWorktreeIds: [...prior, windowsDriveSeparatorKey(formerId)]
    })
  }
  await store.flushPendingOrThrowAsync?.()
}
