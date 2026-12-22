import { lstat, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { resolveGitCommonDirectory } from '../../../shared/git/metadata/git-common-directory'
import { doesLinkedWorktreeAdminMatchPath } from '../../../shared/git/worktrees/git-worktree-admin'
import type { Repo } from '../../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import { wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import {
  queryWslWorktreeAdmin,
  type LocalWorktreeFilesystemOptions
} from './local-worktree-filesystem'
import { wslUnlockedWorktreeScript } from './wsl-worktree-marker-script'

// The initial listing can outlive a lock change. Check just this checkout on the common path.
export async function canReuseUnlockedListing(
  repo: Repo,
  checkout: GitWorktreeInfo,
  marker?: string,
  options?: LocalWorktreeFilesystemOptions
): Promise<boolean> {
  if (!marker || checkout.locked) {
    return false
  }
  const gitdir = marker.slice(0, marker.lastIndexOf('#'))
  const distro = wslDistroForPath(repo.path) ?? options?.wslDistro
  try {
    if (distro) {
      if ((wslDistroForPath(checkout.path) ?? distro) !== distro) {
        return false
      }
      const status = await queryWslWorktreeAdmin(
        distro,
        [repo.path, checkout.path],
        (repoPath, path) => wslUnlockedWorktreeScript(repoPath, path, gitdir)
      )
      return status === 'unlocked'
    }
    const admin = resolve(checkout.path, gitdir)
    if (dirname(admin) !== join(repo.path, '.git', 'worktrees')) {
      const common = await resolveGitCommonDirectory(repo.path)
      if (
        !common ||
        (await realpath(dirname(admin))) !== (await realpath(join(common, 'worktrees')))
      ) {
        return false
      }
    }
    if (!(await doesLinkedWorktreeAdminMatchPath(admin, checkout.path))) {
      return false
    }
    return await lstat(join(admin, 'locked')).then(
      () => false,
      (error: unknown) => getErrorCode(error) === 'ENOENT'
    )
  } catch {
    return false
  }
}
