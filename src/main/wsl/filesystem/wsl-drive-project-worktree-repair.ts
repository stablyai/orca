/**
 * Repair for a C:\ project's `wsl-authored-worktrees` blocker, on the user's click only: Git for
 * Windows runs `git worktree repair <path>…` for the listed `/mnt/<drive>` worktrees, so their links
 * name drive paths it can follow. Repair only rewrites each named worktree's `.git` file and its
 * `worktrees/<id>/gitdir`; it never deletes. A record whose folder is gone stays as it is.
 */
import { stat } from 'node:fs/promises'
import { toWindowsWslDrivePath } from '../../../shared/file-access/wsl-paths'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { WslWorktreeRepairResult } from '../../../shared/wsl-move/wsl-worktree-repair-types'
import { wslAuthoredWorktreePaths, type WslDriveProjectDeps } from './wsl-drive-project-windows-git'

export type WslDriveProjectRepairDeps = Pick<
  WslDriveProjectDeps,
  'runWindowsGit' | 'readWorktreeLinks'
> & {
  getProjects: () => readonly Pick<Project, 'id' | 'sourceRepoIds'>[]
  getRepos: () => readonly Pick<Repo, 'id' | 'path'>[]
  pathExists?: (path: string) => Promise<boolean>
}

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false
  )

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
  const before = await wslAuthoredWorktreePaths(deps, repo.path)
  const paths: string[] = []
  for (const linuxPath of before) {
    // A worktree inside the distro has no drive path Git for Windows can name.
    const drivePath = toWindowsWslDrivePath(linuxPath)
    if (drivePath && (await pathExists(drivePath))) {
      paths.push(drivePath)
    }
  }
  if (paths.length === 0) {
    return { outcome: 'repaired', repaired: 0, left: before.length }
  }
  try {
    await deps.runWindowsGit(['worktree', 'repair', '--', ...paths], repo.path)
  } catch {
    return { outcome: 'failed', detail: 'git-worktree-repair-failed' }
  }
  // Trust the records, not the exit code: an older Git may exit 0 without fixing a link.
  const after = await wslAuthoredWorktreePaths(deps, repo.path)
  if (after.some((linuxPath) => paths.includes(toWindowsWslDrivePath(linuxPath) ?? ''))) {
    return { outcome: 'failed', detail: 'links-unchanged' }
  }
  return {
    outcome: 'repaired',
    repaired: paths.length,
    left: before.length - paths.length
  }
}
