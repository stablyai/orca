import { resolve } from 'node:path'
import { isDescendantOrEqualAsync } from '../../../filesystem/local-file-io/filesystem-path-containment'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { getLocalTaskFolderRoots } from '../../filesystem/access/local-task-folder-roots'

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
  return getLocalTaskFolderRoots(store).includes(targetPath)
}
