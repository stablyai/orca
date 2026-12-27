import { resolve } from 'node:path'
import {
  isDescendantOrEqualAsync,
  isDescendantOrEqualExact
} from '../../filesystem/local-file-io/filesystem-path-containment'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { hasLocalTaskFolderRoot } from '../../filesystem/access/local-task-folder-roots'

export function resolveRegisteredRootPath(pathValue: string): string {
  if (
    process.platform !== 'win32' &&
    pathValue.length > 1 &&
    pathValue.charCodeAt(0) === 47 &&
    pathValue.charCodeAt(pathValue.length - 1) !== 47 &&
    !pathValue.includes('//') &&
    !pathValue.includes('/.')
  ) {
    return pathValue
  }
  return resolve(pathValue)
}

export function hasDirtyRegisteredOwner(owners: Iterable<{ dirty: boolean }>): boolean {
  for (const owner of owners) {
    if (owner.dirty) {
      return true
    }
  }
  return false
}

export async function findRegisteredWorktreeRoot(
  targetPath: string,
  registeredWorktreeRoots: Iterable<string>
): Promise<string | null> {
  let bestRoot: string | null = null
  // Snapshot before awaiting: the registry is live.
  for (const root of Array.from(registeredWorktreeRoots)) {
    if (
      (!bestRoot || root.length > bestRoot.length) &&
      (await isDescendantOrEqualAsync(targetPath, root))
    ) {
      bestRoot = root
    }
  }
  return bestRoot
}

/** Repo paths and Task Folder roots come from Orca's records; a Git listing never names a Task Folder root. */
export function isRecordedLocalRoot(
  targetPath: string,
  localRepos: Iterable<Pick<Repo, 'path'>>,
  store: Partial<Pick<RuntimeStore, 'getAllWorktreeMeta'>>
): boolean {
  for (const repo of localRepos) {
    if (resolve(repo.path) === targetPath) {
      return true
    }
  }
  return hasLocalTaskFolderRoot(store, targetPath)
}

/** The repo of the recorded worktree that holds `targetPath`, unless a checked root already covers it. */
export function findUncheckedWorktreeRepoId(
  targetPath: string,
  repoIds: Pick<ReadonlySet<string>, 'has'>,
  checkedRoots: readonly string[],
  store: Pick<RuntimeStore, 'getAllWorktreeMeta'>
): string | null {
  for (const id of Object.keys(store.getAllWorktreeMeta())) {
    const recorded = splitWorktreeIdForFilesystem(id)
    if (!recorded || !repoIds.has(recorded.repoId)) {
      continue
    }
    const root = resolve(recorded.worktreePath)
    if (
      isDescendantOrEqualExact(targetPath, root) &&
      !checkedRoots.some((checked) => isDescendantOrEqualExact(root, checked))
    ) {
      return recorded.repoId
    }
  }
  return null
}
