/**
 * WSL Git worktree links in a project already on Git for Windows (D1c, or Use Git for Windows):
 * listed and repaired with D1c's pair rewrite, never `git worktree repair`, which (Git 2.48+) also
 * makes every converted worktree's relative `.git` absolute, so WSL Git loses them. A record whose
 * folder is gone from a present drive is inert and not listed. Drive files only, never a share (E9).
 */
import { normalizeProjectRuntimePreference } from '../../../shared/execution-host/project-runtime-preference'
import type { Project } from '../../../shared/project/project-types'
import type {
  WslDriveProjectWorktreeRepairRequest,
  WslWorktreeRepairResult
} from '../../../shared/wsl-move/wsl-worktree-repair-types'
import { checkWorktreeFolder } from '../../git/worktrees/removal/worktree-git-file-link'
import {
  repairWslDriveProjectWorktrees,
  type WslDriveProjectRepairDeps
} from './wsl-drive-project-worktree-repair'
import {
  applyWslDriveUncWorktreeLinks,
  nodeWorktreeLinkIo,
  planWslDriveUncWorktreeLinks,
  type WorktreeLinkIo
} from './wsl-drive-unc-worktree-links'

export type ConvertedWorktreeLinkDeps = Omit<WslDriveProjectRepairDeps, 'getProjects'> & {
  getProjects: () => readonly Pick<
    Project,
    'id' | 'sourceRepoIds' | 'localWindowsRuntimePreference'
  >[]
  /** Whether a drive-letter path's drive was last known mapped to a distro share; never reads it. */
  driveMapsIntoWsl?: (path: string) => boolean
  worktreeLinkIo?: WorktreeLinkIo
}

/** Orca's Git already runs on Windows while terminals stay in WSL. */
export function projectRunsWindowsGit(
  project: Pick<Project, 'localWindowsRuntimePreference'>
): boolean {
  const preference = normalizeProjectRuntimePreference(project.localWindowsRuntimePreference)
  return preference.kind === 'wsl' && preference.git === 'windows-host'
}

/** A drive mapped into a distro is never read: it would start that distro. */
function guardedPlanDeps(deps: ConvertedWorktreeLinkDeps) {
  const io = deps.worktreeLinkIo ?? nodeWorktreeLinkIo
  const checkFolder = deps.checkFolder ?? checkWorktreeFolder
  const mapped = (path: string): boolean => deps.driveMapsIntoWsl?.(path) === true
  return {
    runWindowsGit: deps.runWindowsGit,
    readWorktreeRecords: deps.readWorktreeRecords,
    checkFolder: (path: string) =>
      mapped(path) ? Promise.resolve({ state: 'unreadable' as const }) : checkFolder(path),
    driveRootExists: (path: string) =>
      mapped(path) ? Promise.resolve(false) : io.driveRootExists(path)
  }
}

/** The repo's WSL Git worktrees Git for Windows can't follow, as WSL Git names them. */
export async function convertedWslAuthoredWorktreePaths(
  deps: ConvertedWorktreeLinkDeps,
  repoPath: string
): Promise<string[]> {
  const plan = await planWslDriveUncWorktreeLinks(guardedPlanDeps(deps), repoPath)
  return [
    ...plan.links.map((link) => link.record.from.replace(/\/\.git$/, '')),
    ...plan.blocked.map((record) => record.path)
  ]
}

/** Repair on the user's click: the pair rewrite for a project on Git for Windows, else Git's own. */
export async function repairWslDriveProjectWorktreesForRuntime(
  deps: ConvertedWorktreeLinkDeps,
  request: WslDriveProjectWorktreeRepairRequest
): Promise<WslWorktreeRepairResult> {
  const project = deps.getProjects().find((entry) => entry.id === request.projectId)
  if (!project || !projectRunsWindowsGit(project)) {
    return repairWslDriveProjectWorktrees(deps, request)
  }
  const repo = deps.getRepos().find((entry) => entry.id === request.repoId)
  if (
    !project.sourceRepoIds.includes(request.repoId) ||
    !repo ||
    !/^[A-Za-z]:[\\/]/.test(repo.path) ||
    deps.driveMapsIntoWsl?.(repo.path) === true
  ) {
    return { outcome: 'failed', detail: 'repo-not-in-project' }
  }
  const plan = await planWslDriveUncWorktreeLinks(guardedPlanDeps(deps), repo.path)
  if (plan.blocked.length > 0) {
    return { outcome: 'blocked', createdBy: 'wsl-git', records: plan.blocked }
  }
  if (plan.links.length === 0) {
    return { outcome: 'repaired', repaired: 0 }
  }
  // Per pair, only sides still reading as WSL Git wrote them; already-converted pairs aren't planned.
  const pending = await applyWslDriveUncWorktreeLinks(plan.links, deps.worktreeLinkIo)
  if (pending.length === plan.links.length) {
    return { outcome: 'failed', detail: 'links-unchanged' }
  }
  return { outcome: 'repaired', repaired: plan.links.length - pending.length }
}
