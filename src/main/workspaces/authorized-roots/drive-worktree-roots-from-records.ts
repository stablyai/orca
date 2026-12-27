import { lstat } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { readWorktreeAdminDirectories } from '#shared/git/worktrees/git-worktree-admin'
import { wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'

/**
 * The worktrees on Windows drives that a Windows-drive repo's own Git records name, for when its
 * Git runs in a stopped distro. Neither the repo nor these worktrees need the distro.
 */
export async function listDriveWorktreeRootsFromRecords(
  repoPath: string,
  wslDistro: string | undefined
): Promise<string[]> {
  if (wslDistroForPath(repoPath)) {
    return []
  }
  try {
    // A `.git` file or link may lead into the distro, and following it would start it.
    if (!(await lstat(join(repoPath, '.git'))).isDirectory()) {
      return []
    }
    const directories = await readWorktreeAdminDirectories(repoPath, { wslDistro })
    return directories.flatMap(({ gitFilePath, worktreePath }) =>
      gitFilePath &&
      worktreePath &&
      basename(gitFilePath) === '.git' &&
      !wslDistroForPath(worktreePath)
        ? [resolve(worktreePath)]
        : []
    )
  } catch {
    return []
  }
}
