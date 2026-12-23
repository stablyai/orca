import { lstat, realpath, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { doesLinkedWorktreeAdminMatchPath } from '../../../shared/git/worktrees/git-worktree-admin'
import {
  queryWslWorktreeAdmin,
  type LocalWorktreeFilesystemOptions
} from './local-worktree-filesystem'
import { wslAdminIdentityScript } from './wsl-worktree-marker-script'
import { wslDistroForCommand } from '../../../shared/file-access/wsl-paths'
import { CheckoutIdentityRefusal } from '../../../shared/worktree/removal/removal'

// File identities end in `#<inode>`; symlink identities end in this tag plus the admin dir's dev:ino.
const SYMLINK_MARKER_TAG = '#symlink:'

/** Git recreates the admin dir on remove + add, so its dev:ino tells a reused admin name apart, as the `.git` file inode does for file markers. */
async function adminDirIdentity(adminDir: string): Promise<string> {
  const { dev, ino } = await stat(adminDir, { bigint: true })
  return `${adminDir}${SYMLINK_MARKER_TAG}${dev}:${ino}`
}

/** git-annex swaps a linked worktree's `.git` file for a symlink to its admin directory; accept it only when that directory's `gitdir` points back at this checkout, as `git worktree` validates. */
export async function readSymlinkMarkerIdentity(
  worktreePath: string,
  gitFile: string
): Promise<string | undefined> {
  try {
    const [adminDir, checkout] = await Promise.all([realpath(gitFile), realpath(worktreePath)])
    // lstat first: reading a FIFO or device named `gitdir` would block the read.
    if (!(await lstat(join(adminDir, 'gitdir'))).isFile()) {
      return undefined
    }
    return (await doesLinkedWorktreeAdminMatchPath(adminDir, checkout))
      ? await adminDirIdentity(adminDir)
      : undefined
  } catch {
    return undefined
  }
}

function isSymlinkMarkerIdentity(identity: string): boolean {
  return identity.startsWith(SYMLINK_MARKER_TAG, identity.lastIndexOf('#'))
}

/** An archive hook may swap an accepted `.git` symlink back to a `gitdir:` file naming the same, never recreated, admin directory. */
export async function isSymlinkMarkerConversion(
  worktreePath: string,
  current: string,
  accepted: string,
  options: LocalWorktreeFilesystemOptions
): Promise<boolean> {
  if (isSymlinkMarkerIdentity(current) || !isSymlinkMarkerIdentity(accepted)) {
    return false
  }
  try {
    const gitdir = current.slice(0, current.lastIndexOf('#'))
    const distro = wslDistroForCommand(worktreePath, options.wslDistro?.trim())
    if (distro) {
      const guest = await queryWslWorktreeAdmin(distro, [worktreePath], (target) =>
        wslAdminIdentityScript(target, gitdir)
      )
      return guest === accepted
    }
    const adminDir = await realpath(resolve(worktreePath, gitdir))
    return (await adminDirIdentity(adminDir)) === accepted
  } catch {
    return false
  }
}

/** `git worktree remove` rejects a symlinked `.git` even with --force; refuse before Orca tears anything down. */
export function assertGitCanRemoveMarker(worktreePath: string, gitdir: string | undefined): void {
  if (gitdir !== undefined && isSymlinkMarkerIdentity(gitdir)) {
    throw new CheckoutIdentityRefusal(
      `Git cannot remove ${worktreePath} while its .git is a symlink (git-annex), so Orca left it in place. Restore the .git file first, for example from an orca.yaml archive hook (the CLI runs it only with --run-hooks).`
    )
  }
}
