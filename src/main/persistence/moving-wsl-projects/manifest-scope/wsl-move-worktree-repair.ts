/**
 * Repair for the move's `windows-git-worktrees` refusal, on the user's click only: the WSL host's
 * own Git runs `git worktree repair <path>…` for the listed worktrees, so their links name Linux
 * paths the host can follow. Repair only rewrites each named worktree's `.git` file and its
 * `worktrees/<id>/gitdir`; it never deletes. A record whose folder is gone stays as it is.
 */
import { stat } from 'node:fs/promises'
import { toWindowsWslUncPath } from '../../../../shared/file-access/wsl-paths'
import {
  wslMoveSourcePathToLinux,
  type WslMappedDrive
} from '../../../../shared/wsl-move/wsl-mapped-drive-paths'
import type { WslWorktreeRepairResult } from '../../../../shared/wsl-move/wsl-worktree-repair-types'
import { windowsGitWorktreeLinks } from './wsl-move-windows-git-worktrees'

export type WslMoveWorktreeRepairDeps = {
  /** A fresh running check; a stopped distro is never booted by a read or by Git. */
  isDistroRunning: (distro: string) => Promise<boolean>
  /** Runs Git inside the distro (its own Linux Git); resolves false on a non-zero exit. */
  runHostGit: (distro: string, linuxCwd: string, args: string[]) => Promise<boolean>
  /** A distro path as this process reads it; the share's spelling on Windows. */
  readablePath?: (linuxPath: string, distro: string) => string
}

export type WslMoveWorktreeRepairTarget = {
  /** The repo's saved path, a mapped drive (`W:\…`) or a distro share path. */
  repoPath: string
  distro: string
  mappedDrives: readonly WslMappedDrive[]
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false
  )
}

/** `W:/home/me/wt/.git` -> `/home/me/wt`; null when the drive doesn't map into this distro. */
function worktreeLinuxPath(
  link: string,
  distro: string,
  mappedDrives: readonly WslMappedDrive[]
): string | null {
  const folder = link.replace(/[\\/]\.git$/i, '')
  return wslMoveSourcePathToLinux(folder, distro, mappedDrives)
}

export async function repairWslMoveWindowsGitWorktrees(
  deps: WslMoveWorktreeRepairDeps,
  target: WslMoveWorktreeRepairTarget
): Promise<WslWorktreeRepairResult> {
  const { distro, mappedDrives } = target
  const linuxRepo = wslMoveSourcePathToLinux(target.repoPath, distro, mappedDrives)
  if (!linuxRepo) {
    return { outcome: 'failed', detail: 'repo-not-in-distro' }
  }
  // Before any share read: reading `\\wsl.localhost` boots a stopped distro.
  if (!(await deps.isDistroRunning(distro))) {
    return { outcome: 'distro-stopped', distro }
  }
  const readable = deps.readablePath ?? toWindowsWslUncPath
  const before = await windowsGitWorktreeLinks(readable(linuxRepo, distro), distro)
  if (before === 'windows-git-dir') {
    return { outcome: 'failed', detail: 'windows-git-dir' }
  }
  const paths: string[] = []
  for (const link of before) {
    const path = worktreeLinuxPath(link, distro, mappedDrives)
    if (path && (await exists(readable(path, distro)))) {
      paths.push(path)
    }
  }
  if (paths.length === 0) {
    return { outcome: 'repaired', repaired: 0, left: before.length }
  }
  // Explicit paths: Git only touches these worktrees' links (plus already-valid ones it leaves).
  if (!(await deps.runHostGit(distro, linuxRepo, ['worktree', 'repair', '--', ...paths]))) {
    return { outcome: 'failed', detail: 'git-worktree-repair-failed' }
  }
  // Trust the records, not the exit code: an older Git may exit 0 without fixing a link.
  const after = await windowsGitWorktreeLinks(readable(linuxRepo, distro), distro)
  const unfixed =
    after === 'windows-git-dir' ||
    after.some((link) => paths.includes(worktreeLinuxPath(link, distro, mappedDrives) ?? ''))
  if (unfixed) {
    return { outcome: 'failed', detail: 'links-unchanged' }
  }
  return {
    outcome: 'repaired',
    repaired: paths.length,
    left: before.length - paths.length
  }
}
