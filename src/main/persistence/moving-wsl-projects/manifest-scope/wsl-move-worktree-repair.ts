/**
 * Repair for the move's `windows-git-worktrees` refusal, on the user's confirmed click only: the
 * WSL host's own Git runs `git worktree repair <path>…` for the repo's worktrees, so their links
 * name Linux paths the host can follow. All or nothing: unless every record is a live worktree
 * whose `.git` points back at it, nothing is touched. Repair only rewrites each named worktree's
 * `.git` file and its `worktrees/<id>/gitdir`; it never deletes.
 */
import { resolve } from 'node:path'
import { toWindowsWslUncPath } from '#shared/file-access/wsl-paths'
import {
  wslMoveSourcePathToLinux,
  type WslMappedDrive
} from '#shared/wsl-move/wsl-mapped-drive-paths'
import {
  gitTooOldForWorktreeRepair,
  type WslWorktreeRepairBlockedRecord,
  type WslWorktreeRepairResult
} from '#shared/wsl-move/wsl-worktree-repair-types'
import { isForeignLink } from '../../../git/worktrees/removal/worktree-prune-guard'
import { checkWorktreeFolder } from '../../../git/worktrees/removal/worktree-git-file-link'
import {
  windowsGitWorktreeRecords,
  type WslMoveWorktreeRecord
} from './wsl-move-windows-git-worktrees'

export type WslMoveWorktreeRepairDeps = {
  /** A fresh running check; a stopped distro is never booted by a read or by Git. */
  isDistroRunning: (distro: string) => Promise<boolean>
  /** Runs the distro's own Git, never starting the distro; `ok` false unless it exits with 0. */
  runHostGit: (
    distro: string,
    linuxCwd: string,
    args: string[]
  ) => Promise<{ ok: boolean; stdout: string }>
  /** A distro path as this process reads it; the share's spelling on Windows. */
  readablePath?: (linuxPath: string, distro: string) => string
}

export type WslMoveWorktreeRepairTarget = {
  /** The repo's saved path, a mapped drive (`W:\…`) or a distro share path. */
  repoPath: string
  distro: string
  mappedDrives: readonly WslMappedDrive[]
}

const folderOf = (link: string): string => link.replace(/[\\/]\.git$/i, '')

type Plan = { paths: string[]; blocked: WslWorktreeRepairBlockedRecord[] }

/** Each record's Linux worktree path, or why Repair can't name it. */
async function planRepair(
  commonDir: string,
  records: readonly WslMoveWorktreeRecord[],
  target: WslMoveWorktreeRepairTarget,
  readable: (linuxPath: string) => string
): Promise<Plan> {
  const plan: Plan = { paths: [], blocked: [] }
  for (const { id, link } of records) {
    const shown = folderOf(link)
    const linux = wslMoveSourcePathToLinux(shown, target.distro, target.mappedDrives)
    if (!linux) {
      plan.blocked.push({ path: shown, reason: 'out-of-reach' })
      continue
    }
    const folder = await checkWorktreeFolder(readable(linux))
    if (folder.state !== 'present') {
      plan.blocked.push({ path: shown, reason: folder.state })
      continue
    }
    // Repair rewrites the folder's `.git`: it must point back at this repo's record, not another's.
    const backlink = folder.link
    const backLinux = !backlink
      ? null
      : isForeignLink(backlink, true)
        ? wslMoveSourcePathToLinux(backlink, target.distro, target.mappedDrives)
        : backlink.startsWith('/')
          ? backlink
          : null
    const backReadable = backLinux
      ? readable(backLinux)
      : backlink && resolve(readable(linux), backlink)
    if (!backReadable || resolve(backReadable) !== resolve(commonDir, 'worktrees', id)) {
      plan.blocked.push({ path: shown, reason: 'other-repo' })
      continue
    }
    plan.paths.push(linux)
  }
  return plan
}

export async function repairWslMoveWindowsGitWorktrees(
  deps: WslMoveWorktreeRepairDeps,
  target: WslMoveWorktreeRepairTarget
): Promise<WslWorktreeRepairResult> {
  const { distro } = target
  const linuxRepo = wslMoveSourcePathToLinux(target.repoPath, distro, target.mappedDrives)
  if (!linuxRepo) {
    return { outcome: 'failed', detail: 'repo-not-in-distro' }
  }
  // Before any share read: reading `\\wsl.localhost` boots a stopped distro.
  if (!(await deps.isDistroRunning(distro))) {
    return { outcome: 'distro-stopped', distro }
  }
  const readable = (path: string): string =>
    (deps.readablePath ?? toWindowsWslUncPath)(path, distro)
  const before = await windowsGitWorktreeRecords(readable(linuxRepo), distro)
  if (before === 'windows-git-dir') {
    return { outcome: 'failed', detail: 'windows-git-dir' }
  }
  const plan = await planRepair(before.commonDir, before.records, target, readable)
  if (plan.blocked.length > 0) {
    return { outcome: 'blocked', createdBy: 'git-for-windows', records: plan.blocked }
  }
  if (plan.paths.length === 0) {
    return { outcome: 'repaired', repaired: 0 }
  }
  // Again just before Git: the distro may have stopped while the share was read.
  if (!(await deps.isDistroRunning(distro))) {
    return { outcome: 'distro-stopped', distro }
  }
  const version = await deps.runHostGit(distro, linuxRepo, ['--version'])
  const tooOld = version.ok ? gitTooOldForWorktreeRepair(version.stdout) : null
  if (tooOld) {
    return { outcome: 'git-too-old', distro, version: tooOld }
  }
  // Explicit paths: Git only touches these worktrees' links (plus already-valid ones it leaves).
  const args = ['worktree', 'repair', '--', ...plan.paths]
  const { ok } = await deps.runHostGit(distro, linuxRepo, args)
  // It may have stopped before or while Git ran; the read below would start it.
  if (!(await deps.isDistroRunning(distro))) {
    return { outcome: 'distro-stopped', distro }
  }
  if (!ok) {
    return { outcome: 'failed', detail: 'git-worktree-repair-failed' }
  }
  // Trust the records, not the exit code: an older Git may exit 0 without fixing a link.
  const after = await windowsGitWorktreeRecords(readable(linuxRepo), distro)
  if (after === 'windows-git-dir' || after.records.length > 0) {
    return { outcome: 'failed', detail: 'links-unchanged' }
  }
  return { outcome: 'repaired', repaired: plan.paths.length }
}
