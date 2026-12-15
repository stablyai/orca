import fs from 'node:fs/promises'
import path from 'node:path'
import { worktreeSymlinkTypeCandidates } from '../../../ipc/worktrees/linked-paths/worktree-symlinks'
import { runTaskFolderGit } from './task-folder-git'
import {
  assertPathContainedWithoutIntermediateSymlinks,
  assertRealTaskFolderRoot
} from './task-folder-symlink'

// Keep the Git checkout outside the anchor so removing the anchor cannot delete companion changes.
export async function linkNestedCompanion(
  anchorSource: string,
  anchorCheckout: string,
  memberSource: string,
  memberCheckout: string
): Promise<boolean> {
  const rel = path.relative(anchorSource, memberSource)
  const segments = rel.split(path.sep)
  if (
    !rel ||
    path.isAbsolute(rel) ||
    segments.some(
      (segment) => segment === '..' || /^\.git[ .]*$/i.test(segment) || segment.includes(':')
    )
  ) {
    return false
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
    return false
  }

  const root = await assertRealTaskFolderRoot(anchorCheckout)
  if (!root) {
    return false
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
        return false
      }
    }
  }
  const link = path.join(anchorCheckout, rel)
  if (!(await assertPathContainedWithoutIntermediateSymlinks(root, link))) {
    return false
  }
  for (const type of worktreeSymlinkTypeCandidates(process.platform, true)) {
    try {
      const target =
        process.platform === 'win32' ? memberCheckout : path.relative(parent, memberCheckout)
      await fs.symlink(target, link, type)
      return true
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
        return false
      }
      if (type !== 'junction') {
        console.warn('[task-folder] Nested link unavailable, using sibling checkout', error)
      }
    }
  }
  return false
}
