import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import { isGitFileWorktreePath } from '../../git/worktrees/removal/prunable-worktree-registration-removal'

import {
  type LocalWorktreeFilesystemOptions,
  getLocalWorktreePathAccess
} from './local-worktree-filesystem'
import { isWorktreeFolderProvenDeleted } from './worktree-folder-deletion-proof'
import { readCheckoutRootState } from './worktree-removal-gitdir-identity'

/** True only when a linked, unlocked, prunable worktree path (not ending in `.git`) is freshly verified absent (ENOENT/ENOTDIR) and not just on a drive that is away. Throws on unreadable/permission errors. */
export async function isMissingPrunableWorktreeRegistration(
  worktree: Pick<
    GitWorktreeInfo,
    'path' | 'head' | 'prunable' | 'locked' | 'isMainWorktree' | 'isBare'
  >,
  repoPath: string,
  options: LocalWorktreeFilesystemOptions = {}
): Promise<boolean> {
  if (
    worktree.prunable !== true ||
    worktree.locked === true ||
    worktree.isMainWorktree ||
    worktree.isBare ||
    isGitFileWorktreePath(worktree.path)
  ) {
    return false
  }
  const isAbsent = async (): Promise<boolean> =>
    (await readCheckoutRootState(worktree.path, options)).kind === 'absent'
  // Absent again after the proof: the drive may have come back in between.
  return (
    (await isAbsent()) &&
    (await isWorktreeFolderProvenDeleted(worktree, repoPath, options)) &&
    (await isAbsent())
  )
}

/** Malformed .git paths must never resolve cleanup to a parent checkout. */
export async function isPrunableGitFileWorktree(
  worktree: GitWorktreeInfo,
  options: LocalWorktreeFilesystemOptions = {}
): Promise<boolean> {
  if (
    worktree.prunable !== true ||
    worktree.isMainWorktree ||
    worktree.isBare ||
    worktree.locked ||
    !worktree.branch.startsWith('refs/heads/') ||
    worktree.branch === 'refs/heads/' ||
    !worktree.head ||
    worktree.path.split(/[\\/]/).at(-1) !== '.git'
  ) {
    return false
  }
  const access = getLocalWorktreePathAccess(options, worktree.path)
  const entry = await access.statPath(worktree.path).catch((error: unknown) => {
    // A vanished marker leaves missing-path recovery to its existing stricter gate.
    if (isENOENT(error)) {
      return null
    }
    throw error
  })
  if (!entry || typeof entry !== 'object') {
    return false
  }
  // WSL returns the owning guest's lstat-equivalent type; native lstat rejects symlinks too.
  return (
    ('type' in entry && entry.type === 'file') ||
    ('isFile' in entry && typeof entry.isFile === 'function' && entry.isFile() === true)
  )
}
