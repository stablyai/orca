/**
 * WSL Git worktree links in a project already on Git for Windows (converted from a UNC drive path,
 * or Use Git for Windows): listed and repaired with the conversion's pair rewrite, never `git
 * worktree repair`, which (Git 2.48+) also makes every converted worktree's relative `.git`
 * absolute, so WSL Git loses them. A record whose folder is gone from a present drive is inert and
 * not listed. Drive files only, never a share.
 */
import { isRepoOnCatalogHost } from '#shared/execution-host/execution-host'
import { projectRunsWindowsGit } from '../../../shared/execution-host/project-runtime-preference'
import type { Project } from '../../../shared/project/project-types'
import type {
  WslDriveProjectWorktreeRepairRequest,
  WslWorktreeRepairResult
} from '../../../shared/wsl-move/wsl-worktree-repair-types'
import { checkWorktreeFolder } from '../../git/worktrees/removal/worktree-git-file-link'
import { WorktreeLinksUnreadableError } from '../../git/worktrees/removal/worktree-prune-guard'
import {
  repairWslDriveProjectWorktrees,
  withoutDistroWorktrees,
  type WslDriveProjectRepairDeps
} from './wsl-drive-project-worktree-repair'
import {
  askDistroFolder,
  readRunningDistroDriveMounts,
  windowsDrivePathOf
} from './wsl-drive-unc-mounts'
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
  /** The project has left WSL, whatever its saved preference says. */
  isOnWindows?: boolean
  worktreeLinkIo?: WorktreeLinkIo
}

/** A drive mapped into a distro is never read: it would start that distro. */
export function guardedWorktreeLinkPlanDeps(deps: ConvertedWorktreeLinkDeps) {
  const io = deps.worktreeLinkIo ?? nodeWorktreeLinkIo
  const checkFolder = deps.checkFolder ?? checkWorktreeFolder
  const mapped = (path: string): boolean => deps.driveMapsIntoWsl?.(path) === true
  return {
    runWindowsGit: deps.runWindowsGit,
    readWorktreeRecords: deps.readWorktreeRecords,
    drivePathOf: deps.drivePathOf,
    askDistroFolder: deps.askDistroFolder,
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
  const plan = await planWslDriveUncWorktreeLinks(guardedWorktreeLinkPlanDeps(deps), repoPath)
  return [
    ...plan.links.map((link) => link.record.from.replace(/\/\.git$/, '')),
    ...plan.blocked.map((record) => record.path)
  ]
}

/** Repair by what the project's running distro says of each path; it is never started for this. */
export async function repairWorktreesAsDistroMounts(
  deps: ConvertedWorktreeLinkDeps,
  request: WslDriveProjectWorktreeRepairRequest,
  /** Null when the project runs on Windows or its distro is gone. */
  distro: string | null
): Promise<WslWorktreeRepairResult> {
  if (isOnOtherHost(deps, request)) {
    return { outcome: 'other-host' }
  }
  if (!distro) {
    return repairWslDriveProjectWorktreesForRuntime(deps, request)
  }
  const mounts = await readRunningDistroDriveMounts(distro)
  if (Array.isArray(mounts)) {
    return repairWslDriveProjectWorktreesForRuntime(
      {
        ...deps,
        drivePathOf: (path) => windowsDrivePathOf(path, mounts),
        askDistroFolder: (...paths) => askDistroFolder(distro, ...paths, mounts)
      },
      request
    )
  }
  // Unasked, the distro may have any of them itself, so all are left alone.
  const result = await repairWslDriveProjectWorktreesForRuntime(
    { ...deps, drivePathOf: () => null },
    request
  )
  if (result.outcome !== 'repaired' || !result.skipped) {
    return result
  }
  return mounts === 'stopped'
    ? { outcome: 'distro-stopped', distro }
    : { outcome: 'failed', detail: 'distro-unverifiable' }
}

function isOnOtherHost(
  deps: ConvertedWorktreeLinkDeps,
  { projectId, repoId }: WslDriveProjectWorktreeRepairRequest
): boolean {
  const project = deps.getProjects().find(({ id }) => id === projectId)
  const repos = deps.getRepos().filter(({ id }) => id === repoId)
  return (
    project?.sourceRepoIds.includes(repoId) === true &&
    repos.length > 0 &&
    !repos.some(isRepoOnCatalogHost)
  )
}

/** Repair on the user's click: the pair rewrite where Orca runs Git for Windows, else Git's own. */
export async function repairWslDriveProjectWorktreesForRuntime(
  deps: ConvertedWorktreeLinkDeps,
  request: WslDriveProjectWorktreeRepairRequest
): Promise<WslWorktreeRepairResult> {
  try {
    return await repairWorktreesForRuntime(
      {
        ...deps,
        // Another host's `C:\` path would name a folder of this computer; Git on a drive mapped into
        // a distro would start that distro.
        getRepos: () =>
          deps
            .getRepos()
            .filter((repo) => isRepoOnCatalogHost(repo) && !deps.driveMapsIntoWsl?.(repo.path))
      },
      request
    )
  } catch (error) {
    if (!(error instanceof WorktreeLinksUnreadableError)) {
      throw error
    }
    return { outcome: 'records-unreadable', path: error.adminPath }
  }
}

async function repairWorktreesForRuntime(
  deps: ConvertedWorktreeLinkDeps,
  request: WslDriveProjectWorktreeRepairRequest
): Promise<WslWorktreeRepairResult> {
  const project = deps.getProjects().find((entry) => entry.id === request.projectId)
  if (!project || !(deps.isOnWindows || projectRunsWindowsGit(project))) {
    return repairWslDriveProjectWorktrees(deps, request)
  }
  const repo = deps.getRepos().find((entry) => entry.id === request.repoId)
  if (
    !project.sourceRepoIds.includes(request.repoId) ||
    !repo ||
    !/^[A-Za-z]:[\\/]/.test(repo.path)
  ) {
    return { outcome: 'failed', detail: 'repo-not-in-project' }
  }
  const plan = await planWslDriveUncWorktreeLinks(guardedWorktreeLinkPlanDeps(deps), repo.path)
  const { blocked, skipped } = withoutDistroWorktrees(plan.blocked)
  const left = {
    ...(skipped.length > 0 && { skipped }),
    ...(blocked.length > 0 && { notRepaired: blocked })
  }
  // On Windows the others have no Git until repaired, and there may be no WSL Git to fix this one.
  if (blocked.length > 0 && !deps.isOnWindows) {
    return { outcome: 'blocked', createdBy: 'wsl-git', records: blocked }
  }
  if (plan.links.length === 0) {
    return { outcome: 'repaired', repaired: 0, ...left }
  }
  // Per pair, only sides still reading as WSL Git wrote them; already-converted pairs aren't planned.
  const { written } = await applyWslDriveUncWorktreeLinks(plan.links, deps.worktreeLinkIo)
  if (written === plan.links.length) {
    return { outcome: 'repaired', repaired: written, ...left }
  }
  // Trust the records: a locked pair, or one changed since the plan, may still name a Linux path.
  const remaining = (await convertedWslAuthoredWorktreePaths(deps, repo.path)).filter(
    (path) => !skipped.includes(path) && !blocked.some((record) => record.path === path)
  )
  if (written === 0 && remaining.length > 0) {
    return { outcome: 'failed', detail: 'links-unchanged' }
  }
  return {
    outcome: 'repaired',
    repaired: written,
    ...(remaining.length > 0 ? { remaining } : {}),
    ...left
  }
}
