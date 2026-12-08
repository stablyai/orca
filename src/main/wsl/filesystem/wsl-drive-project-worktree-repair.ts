/**
 * Repair for a C:\ project's `wsl-authored-worktrees` blocker, on the user's click only: Git for
 * Windows runs `git worktree repair <path>…` for the repo's `/mnt/<drive>` worktrees, so their
 * links name drive paths it can follow. All or nothing: unless every WSL-written record is a live
 * drive worktree whose `.git` points back at it, nothing is touched. Repair only rewrites each
 * named worktree's `.git` file and its `worktrees/<id>/gitdir`; it never deletes.
 */
import { stat } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import { toWindowsWslDrivePath } from '../../../shared/file-access/wsl-paths'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  gitTooOldForWorktreeRepair,
  type WslWorktreeRepairBlockedRecord,
  type WslWorktreeRepairResult
} from '../../../shared/wsl-move/wsl-worktree-repair-types'
import { readWorktreeGitFileLink } from '../../git/worktrees/removal/worktree-git-file-link'
import { isForeignLink, readWorktreeLinks } from '../../git/worktrees/removal/worktree-prune-guard'
import type { WslDriveProjectDeps } from './wsl-drive-project-windows-git'

export type WslDriveProjectRepairDeps = Pick<WslDriveProjectDeps, 'runWindowsGit'> & {
  getProjects: () => readonly Pick<Project, 'id' | 'sourceRepoIds'>[]
  getRepos: () => readonly Pick<Repo, 'id' | 'path'>[]
  /** Each record under `<commonDir>/worktrees`: its folder (`entry`) and its `gitdir` link. */
  readWorktreeRecords?: (commonDir: string) => Promise<{ entry: string; link: string }[]>
  /** The `gitdir:` link in a worktree folder's `.git` file. */
  readGitFileLink?: (worktreeDir: string) => Promise<string | null>
  pathExists?: (path: string) => Promise<boolean>
}

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false
  )

// Windows paths compare without case or slash style.
const sameWindowsPath = (a: string, b: string): boolean =>
  win32.resolve(a).toLowerCase() === win32.resolve(b).toLowerCase()

/** The records WSL Git wrote: Linux links Git for Windows can't follow. */
async function wslRecords(
  deps: WslDriveProjectRepairDeps,
  commonDir: string
): Promise<{ entry: string; link: string }[]> {
  const read =
    deps.readWorktreeRecords ?? ((dir: string) => readWorktreeLinks(join(dir, 'worktrees')))
  return (await read(commonDir)).filter(({ link }) => isForeignLink(link, false))
}

export async function repairWslDriveProjectWorktrees(
  deps: WslDriveProjectRepairDeps,
  request: { projectId: string; repoId: string }
): Promise<WslWorktreeRepairResult> {
  const project = deps.getProjects().find((entry) => entry.id === request.projectId)
  const repo = deps.getRepos().find((entry) => entry.id === request.repoId)
  // Only a repo of this project, on a Windows drive: the blocker never names anything else.
  if (
    !project?.sourceRepoIds.includes(request.repoId) ||
    !repo ||
    !/^[A-Za-z]:[\\/]/.test(repo.path)
  ) {
    return { outcome: 'failed', detail: 'repo-not-in-project' }
  }
  const pathExists = deps.pathExists ?? exists
  const readGitFileLink = deps.readGitFileLink ?? readWorktreeGitFileLink
  const commonDir = win32.resolve(
    repo.path,
    (await deps.runWindowsGit(['rev-parse', '--git-common-dir'], repo.path)).trim()
  )
  const records = await wslRecords(deps, commonDir)
  const paths: string[] = []
  const blocked: WslWorktreeRepairBlockedRecord[] = []
  for (const { entry, link } of records) {
    const shown = link.replace(/\/\.git$/, '')
    // A worktree inside the distro has no drive path Git for Windows can name.
    const drivePath = toWindowsWslDrivePath(shown)
    if (!drivePath) {
      blocked.push({ path: shown, reason: 'out-of-reach' })
      continue
    }
    if (!(await pathExists(drivePath))) {
      blocked.push({ path: shown, reason: 'missing' })
      continue
    }
    // Repair rewrites the folder's `.git`: it must point back at this repo's record, not another's.
    const backlink = await readGitFileLink(drivePath)
    const back = backlink && (toWindowsWslDrivePath(backlink) ?? win32.resolve(drivePath, backlink))
    if (!back || !sameWindowsPath(back, entry)) {
      blocked.push({ path: shown, reason: 'other-repo' })
      continue
    }
    paths.push(drivePath)
  }
  if (blocked.length > 0) {
    return { outcome: 'blocked', createdBy: 'wsl-git', records: blocked }
  }
  if (paths.length === 0) {
    return { outcome: 'repaired', repaired: 0 }
  }
  const tooOld = gitTooOldForWorktreeRepair(
    await deps.runWindowsGit(['--version'], repo.path).catch(() => '')
  )
  if (tooOld) {
    return { outcome: 'git-too-old', distro: null, version: tooOld }
  }
  try {
    await deps.runWindowsGit(['worktree', 'repair', '--', ...paths], repo.path)
  } catch {
    return { outcome: 'failed', detail: 'git-worktree-repair-failed' }
  }
  // Trust the records, not the exit code: an older Git may exit 0 without fixing a link.
  if ((await wslRecords(deps, commonDir)).length > 0) {
    return { outcome: 'failed', detail: 'links-unchanged' }
  }
  return { outcome: 'repaired', repaired: paths.length }
}
