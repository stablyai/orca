import fs from 'node:fs/promises'
import path from 'node:path'
import { worktreeSymlinkTypeCandidates } from '../../../ipc/worktrees/linked-paths/worktree-symlinks'
import { runTaskFolderGit } from './task-folder-git'
import {
  assertPathContainedWithoutIntermediateSymlinks,
  assertRealTaskFolderRoot,
  removeSymlinkOrJunction,
  type TaskFolderRootIdentity,
  verifyTaskFolderRootIdentity
} from './task-folder-symlink'

export type NestedCompanionLink = {
  root: TaskFolderRootIdentity
  link: string
  target: string
  dev: number
  ino: number
  birthtimeMs: number
}

export async function rollbackNestedLinks(links: readonly NestedCompanionLink[]): Promise<void> {
  for (const { root, link, target, dev, ino, birthtimeMs } of links) {
    try {
      if (
        !(await verifyTaskFolderRootIdentity(root)) ||
        !(await assertPathContainedWithoutIntermediateSymlinks(root, link))
      ) {
        continue
      }
      const stat = await fs.lstat(link)
      if (
        stat.isSymbolicLink() &&
        stat.dev === dev &&
        stat.ino === ino &&
        stat.birthtimeMs === birthtimeMs &&
        path.toNamespacedPath(await fs.readlink(link)) === path.toNamespacedPath(target)
      ) {
        await removeSymlinkOrJunction(link)
      }
    } catch {
      // A missing or unverifiable link must not prevent cleanup of the others.
    }
  }
}

// Keep the Git checkout outside the anchor so removing the anchor cannot delete companion changes.
export async function linkNestedCompanion(
  anchorSource: string,
  anchorCheckout: string,
  memberSource: string,
  memberCheckout: string
): Promise<NestedCompanionLink | null> {
  const rel = path.relative(anchorSource, memberSource)
  const segments = rel.split(path.sep)
  if (
    !rel ||
    path.isAbsolute(rel) ||
    segments.some(
      (segment) => segment === '..' || /^\.git[ .]*$/i.test(segment) || segment.includes(':')
    )
  ) {
    return null
  }
  const gitPath = segments.join('/')
  // A directory-only ignore rule may not ignore a symlink at the same location.
  const ignored = await runTaskFolderGit(anchorCheckout, [
    'check-ignore',
    '-q',
    '--',
    gitPath
  ]).then(
    () => true,
    () => false
  )
  if (
    !ignored ||
    (await runTaskFolderGit(anchorCheckout, ['ls-files', '-z', '--', `:(literal)${gitPath}`]))
  ) {
    return null
  }

  const root = await assertRealTaskFolderRoot(anchorCheckout)
  if (!root) {
    return null
  }
  let parent = anchorCheckout
  for (const segment of segments.slice(0, -1)) {
    parent = path.join(parent, segment)
    try {
      await fs.mkdir(parent)
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
        throw error
      }
      const stat = await fs.lstat(parent)
      if (!stat.isDirectory() || stat.isSymbolicLink()) {
        return null
      }
    }
  }
  const link = path.join(anchorCheckout, rel)
  if (!(await assertPathContainedWithoutIntermediateSymlinks(root, link))) {
    return null
  }
  for (const type of worktreeSymlinkTypeCandidates(process.platform, true)) {
    try {
      const target =
        process.platform === 'win32' ? memberCheckout : path.relative(parent, memberCheckout)
      await fs.symlink(target, link, type)
      const { dev, ino, birthtimeMs } = await fs.lstat(link)
      return { root, link, target, dev, ino, birthtimeMs }
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
        return null
      }
      if (type !== 'junction') {
        console.warn('[task-folder] Nested link unavailable, using sibling checkout', error)
      }
    }
  }
  return null
}
