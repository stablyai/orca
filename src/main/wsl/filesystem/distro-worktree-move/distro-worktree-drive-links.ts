/**
 * The worktrees WSL Git made on the project's Windows drive. The move that brings the project to Git
 * for Windows points them at it too: repaired on their own before it, Orca's WSL Git would lose them.
 */
import { isFolderRepo } from '#shared/repository/repo-kind'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { WslDriveUncWorktreeLink } from '#shared/wsl-move/wsl-drive-unc-conversion-types'
import type { WslWorktreeRepairBlockedRecord } from '#shared/wsl-move/wsl-worktree-repair-types'
import {
  guardedWorktreeLinkPlanDeps,
  type ConvertedWorktreeLinkDeps
} from '../wsl-drive-converted-worktree-links'
import { planWslDriveUncWorktreeLinks } from '../wsl-drive-unc-worktree-links'

export type DistroMoveDriveLinks = {
  links: WslDriveUncWorktreeLink[]
  /** As WSL Git names them. */
  paths: string[]
  /** Git for Windows couldn't take these over. */
  blocked: WslWorktreeRepairBlockedRecord[]
}

/** `moving`: the project's worktrees in the distro. Only drive files are read. */
export async function planDistroMoveDriveLinks(
  deps: Omit<ConvertedWorktreeLinkDeps, 'getRepos'> & { getRepos: () => readonly Repo[] },
  projectId: string,
  moving: ReadonlySet<string>
): Promise<DistroMoveDriveLinks> {
  const project = deps.getProjects().find(({ id }) => id === projectId)
  const repos = deps
    .getRepos()
    .filter(
      (repo) =>
        project?.sourceRepoIds.includes(repo.id) &&
        !isFolderRepo(repo) &&
        getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
    )
  // Two of its repos can share a Git folder, and so the records.
  const links = new Map<string, WslDriveUncWorktreeLink>()
  const blocked = new Map<string, WslWorktreeRepairBlockedRecord>()
  for (const { path } of repos) {
    const plan = await planWslDriveUncWorktreeLinks(guardedWorktreeLinkPlanDeps(deps), path)
    plan.links.forEach((link) => links.set(link.record.file.toLowerCase(), link))
    plan.blocked
      .filter((record) => !moving.has(record.path))
      .forEach((record) => blocked.set(record.path, record))
  }
  return {
    links: [...links.values()],
    paths: [...links.values()].map(({ record }) => record.from.replace(/\/\.git$/, '')),
    blocked: [...blocked.values()]
  }
}
