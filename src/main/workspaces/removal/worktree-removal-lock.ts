import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import { CLIENT_REMOVAL_HOME } from './worktree-removal-home-guard'
import { getRegisteredDeletableWorktree } from './worktree-removal-safety'
import { readRepoCommonDirFromGit } from '../../git/worktrees/catalog/worktree-list-reader'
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

export async function refreshRemovalRegistration(
  repo: Repo,
  path: string,
  options?: LocalWorktreeFilesystemOptions
): Promise<GitWorktreeInfo> {
  const rows = await listWorktreesStrict(repo.path, options)
  return getRegisteredDeletableWorktree(repo.path, path, rows, CLIENT_REMOVAL_HOME)
}

// The initial listing can outlive a lock change. Check just this checkout on the common path.
export async function canReuseUnlockedListing(
  repo: Repo,
  checkout: GitWorktreeInfo,
  marker?: string,
  options?: LocalWorktreeFilesystemOptions
): Promise<boolean> {
  return (await probeWorktreeLock(repo, checkout, marker, options)) === 'unlocked'
}

type WorktreeLock = 'locked' | 'unlocked' | 'unknown'

export async function probeWorktreeLock(
  repo: Repo,
  checkout: GitWorktreeInfo,
  marker?: string,
  options?: LocalWorktreeFilesystemOptions
): Promise<WorktreeLock> {
  if (!marker || checkout.locked) {
    return 'unknown'
  }
  const gitdir = marker.slice(0, marker.lastIndexOf('#'))
  const override = options?.wslDistro?.trim() || undefined
  const distro = wslDistroForCommand(repo.path, override)
  // A WSL listing can report its drive-mounted checkout as a Windows path.
  const checkoutDistro = wslDistroForCommand(checkout.path, override ?? distro ?? undefined)
  if (distro && checkoutDistro?.toLowerCase() !== distro.toLowerCase()) {
    return 'unknown'
  }
  try {
    if (distro) {
      let status = await queryWslWorktreeAdmin(distro, [repo.path, checkout.path], (root, path) =>
        wslUnlockedWorktreeScript(`${root}/.git`, path, gitdir)
      )
      if (status === 'locate-common-dir') {
        // Bare, separate and linked repositories can keep their common directory elsewhere.
        const { stdout } = await gitExecFileAsync(['rev-parse', '--git-common-dir'], {
          cwd: repo.path,
          wslDistro: distro
        })
        const common = readGitCommonDir(stdout, repo.path)
        if (!common) {
          return 'unknown'
        }
        status = await queryWslWorktreeAdmin(distro, [common, checkout.path], (root, path) =>
          wslUnlockedWorktreeScript(root, path, gitdir)
        )
      }
      return status === 'unlocked' || status === 'locked' ? status : 'unknown'
    }
    const markerPath = resolve(checkout.path, gitdir)
    const admin = await realpath(markerPath)
    if (dirname(admin) !== join(repo.path, '.git', 'worktrees')) {
      const common =
        (await resolveGitCommonDirectory(repo.path)) ?? (await readRepoCommonDirFromGit(repo.path))
      if (!common || dirname(admin) !== (await realpath(join(common, 'worktrees')))) {
        return 'unknown'
      }
    }
    // Keep the checkout's drive mapping when resolving a relative backlink.
    if (!(await doesLinkedWorktreeAdminMatchPath(admin, checkout.path, {}, markerPath))) {
      return 'unknown'
    }
    return await lstat(join(admin, 'locked')).then(
      (): WorktreeLock => 'locked',
      (error: unknown): WorktreeLock => (getErrorCode(error) === 'ENOENT' ? 'unlocked' : 'unknown')
    )
  } catch {
    return 'unknown'
  }
}
