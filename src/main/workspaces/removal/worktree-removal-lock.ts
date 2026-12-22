import { lstat, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { resolveGitCommonDirectory } from '../../../shared/git/metadata/git-common-directory'
import { doesLinkedWorktreeAdminMatchPath } from '../../../shared/git/worktrees/git-worktree-admin'
import type { Repo } from '../../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import { wslDistroForCommand } from '../../../shared/file-access/wsl-paths'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { readGitCommonDir } from '../../git/repositories/canonical-repo-key'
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
  const override = options?.wslDistro?.trim() || undefined
  const distro = wslDistroForCommand(repo.path, override)
  // A WSL listing can report its drive-mounted checkout as a Windows path.
  const checkoutDistro = wslDistroForCommand(checkout.path, override ?? distro ?? undefined)
  if (checkoutDistro?.toLowerCase() !== distro?.toLowerCase()) {
    return false
  }
  try {
    if (distro) {
      const status = await queryWslWorktreeAdmin(distro, [repo.path, checkout.path], (root, path) =>
        wslUnlockedWorktreeScript(`${root}/.git`, path, gitdir)
      )
      if (status !== 'locate-common-dir') {
        return status === 'unlocked'
      }
      // Bare, separate and linked repositories can keep their common directory elsewhere.
      const { stdout } = await gitExecFileAsync(['rev-parse', '--git-common-dir'], {
        cwd: repo.path,
        wslDistro: distro
      })
      const common = readGitCommonDir(stdout, repo.path)
      return (
        !!common &&
        (await queryWslWorktreeAdmin(distro, [common, checkout.path], (root, path) =>
          wslUnlockedWorktreeScript(root, path, gitdir)
        )) === 'unlocked'
      )
    }
    const markerPath = resolve(checkout.path, gitdir)
    const admin = await realpath(markerPath)
    if (dirname(admin) !== join(repo.path, '.git', 'worktrees')) {
      const common = await resolveGitCommonDirectory(repo.path)
      if (!common || dirname(admin) !== (await realpath(join(common, 'worktrees')))) {
        return false
      }
    }
    // Keep the checkout's drive mapping when resolving a relative backlink.
    if (!(await doesLinkedWorktreeAdminMatchPath(admin, checkout.path, {}, markerPath))) {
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
