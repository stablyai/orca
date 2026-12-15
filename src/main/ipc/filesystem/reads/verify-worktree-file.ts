import { readlink } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { lstatWithoutArchiveLock } from '../../../filesystem/asar-transparent-fs'
import { normalizeExistingPath } from '../../../filesystem/local-file-io/filesystem-path-containment'
import {
  nativeDiskPath,
  worktreeRegularFileExists
} from '../../../filesystem/local-file-io/worktree-regular-file-exists'
import { BACKGROUND_WORKTREE_FS_CONCURRENCY } from '../../../lib/worktree-background-fs-semaphore'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { findRegisteredWorktreeRoot } from '../../worktrees/removal/registered-worktree-root-match'
import {
  ensureAuthorizedRootsCache,
  snapshotRegisteredWorktreeRoots
} from '../../worktrees/removal/registered-worktree-roots-cache'
import { getLocalFolderScopeRoots } from '../access/filesystem-allowed-roots'
import { resolveDesktopAuthorizedPath } from '../access/local-file-access-resolution'
import { getLocalTaskFolders } from '../access/local-task-folder-roots'

function isDirectLink(parent: string, link: string, target: string): boolean {
  // resolve() would erase a detour through a nested checkout like "other/../file".
  if (link.split(/[\\/]/).includes('..')) {
    return link === relative(parent, target)
  }
  return resolve(parent, link) === target
}

async function ownsWorktreeFile(
  root: string,
  file: string,
  source: string,
  store: RuntimeStore
): Promise<boolean> {
  await ensureAuthorizedRootsCache(store)
  const tasks = getLocalTaskFolders(store)
  const roots = new Set([
    ...snapshotRegisteredWorktreeRoots(store),
    ...getLocalFolderScopeRoots(store, store.getRepos()),
    ...tasks.map((task) => task.root)
  ])

  // A registered junction can name a nested checkout from outside its parent.
  const canonical = new Map(
    await mapWithConcurrency(
      [...roots].filter(nativeDiskPath),
      BACKGROUND_WORKTREE_FS_CONCURRENCY,
      async (path) => [path, await normalizeExistingPath(path)] as const
    )
  )
  const paths = [...canonical.values()].filter(nativeDiskPath)
  const owner = await findRegisteredWorktreeRoot(file, paths)
  if (!owner || !paths.includes(root)) {
    return false
  }
  // A link inside another checkout can point back to a file in the active root.
  const entered = await findRegisteredWorktreeRoot(source, [...paths, ...canonical.keys()])
  const sourceOwner = entered && (canonical.get(entered) ?? entered)
  if (sourceOwner !== root && sourceOwner !== owner) {
    return false
  }
  if (source !== file) {
    let parent = root
    for (const segment of relative(root, source).split(sep)) {
      const entry = join(parent, segment)
      const target = await normalizeExistingPath(entry)
      // An indirect link can enter another checkout and return within a single realpath call.
      if (entry !== target && (await lstatWithoutArchiveLock(entry)).isSymbolicLink()) {
        if (!isDirectLink(parent, await readlink(entry), target)) {
          return false
        }
      }
      const entryOwner = await findRegisteredWorktreeRoot(target, paths)
      if (entryOwner !== root && entryOwner !== owner) {
        return false
      }
      parent = target
    }
  }
  if (owner === root) {
    return true
  }
  // Git lists the member checkouts of a Task Folder as individual worktrees.
  return tasks.some(
    (task) =>
      canonical.get(task.root) === root &&
      task.members?.some(
        (member) => member.kind === 'git' && canonical.get(resolve(member.checkoutPath)) === owner
      )
  )
}

export function verifyWorktreeFile(
  worktree: string,
  file: string,
  store: RuntimeStore
): Promise<boolean> {
  return worktreeRegularFileExists(
    worktree,
    file,
    (path) => resolveDesktopAuthorizedPath(path, store),
    (root, target) => ownsWorktreeFile(root, target, resolve(root, relative(worktree, file)), store)
  )
}
