/**
 * Which of a C:\ project's worktrees inside its distro could be made again on the Windows drive.
 * Reads only, and only while the distro runs: a stopped one is reported, never started.
 */
import { join, win32 } from 'node:path'
import { wslUncPathToLinux } from '../../../../shared/file-access/wsl-paths'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type {
  DistroWorktreeMoveBlocker,
  DistroWorktreeMoveCheck,
  DistroWorktreeMovePlan
} from '../../../../shared/wsl-move/distro-worktree-move-types'
import {
  isForeignLink,
  readWorktreeLinks
} from '../../../git/worktrees/removal/worktree-prune-guard'
import {
  getWorktreeCreateCandidate,
  WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS
} from '../../../workspaces/creation/worktree-create-candidates'
import type { WslDistroRunningState } from '../../discovery/wsl-background-distro-gate'
import { windowsGitAvailable, type WslDriveProjectDeps } from '../wsl-drive-project-windows-git'
import { checkDistroWorktree, type DistroWorktreeCheckDeps } from './distro-worktree-move-check'

export type DistroWorktreeMovePlanDeps = Pick<
  WslDriveProjectDeps,
  'getProjects' | 'getRepos' | 'resolveRuntime' | 'runWindowsGit' | 'driveMapsIntoWsl'
> &
  Pick<DistroWorktreeCheckDeps, 'canCreateSymlinks'> & {
    readDistroState: (distro: string) => Promise<WslDistroRunningState>
    runDistroGit: (distro: string, args: string[], linuxPath: string) => Promise<string>
    checkDistroFolder: (
      distro: string,
      linuxPath: string
    ) => ReturnType<DistroWorktreeCheckDeps['checkDistroFolder']>
    /** A Linux path the distro mounts a Windows drive at, as Windows names it; null inside the distro. */
    drivePathOf: (distro: string, linuxPath: string) => string | null
    /** Each record under `<commonDir>/worktrees`: its folder (`entry`) and its `gitdir` link. */
    readWorktreeRecords?: (commonDir: string) => ReturnType<typeof readWorktreeLinks>
    /** Where the project puts a new Windows worktree of this name. */
    newWorktreePath: (repo: Repo, name: string) => string
    /** Whether something is there, or Orca still owns the path. */
    isTaken: (repo: Repo, path: string) => Promise<boolean>
  }

const isDrivePath = (path: string): boolean => /^[A-Za-z]:[\\/]/.test(path)

export async function planDistroWorktreeMoves(
  deps: DistroWorktreeMovePlanDeps,
  request: { projectId: string; repoId: string }
): Promise<DistroWorktreeMovePlan> {
  const project = deps.getProjects().find((entry) => entry.id === request.projectId)
  const repo = deps.getRepos().find((entry) => entry.id === request.repoId)
  const runtime = project && deps.resolveRuntime(project)
  if (
    !project?.sourceRepoIds.includes(request.repoId) ||
    !repo ||
    isFolderRepo(repo) ||
    getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID ||
    !isDrivePath(repo.path) ||
    deps.driveMapsIntoWsl?.(repo.path) === true ||
    runtime?.status !== 'resolved' ||
    runtime.runtime.kind !== 'wsl'
  ) {
    return { outcome: 'not-applicable' }
  }
  if (!(await windowsGitAvailable(deps.runWindowsGit, repo.path))) {
    return { outcome: 'windows-git-missing' }
  }
  const { distro } = runtime.runtime
  const commonDir = win32.resolve(
    repo.path,
    (await deps.runWindowsGit(['rev-parse', '--git-common-dir'], repo.path)).trim()
  )
  const readRecords =
    deps.readWorktreeRecords ??
    ((dir: string) => readWorktreeLinks(join(dir, 'worktrees'), 'throw'))
  let records: Awaited<ReturnType<typeof readRecords>>
  try {
    records = await readRecords(commonDir)
  } catch (error) {
    console.warn('[distro-worktree-move] Could not read the worktree records:', error)
    return { outcome: 'records-unreadable' }
  }
  const linuxLinks = records.filter(({ link }) => isForeignLink(link, false))
  const recordedPaths = records.flatMap(({ link }) => distroFolderOf(link, distro) ?? [])
  const pickTarget = targetPicker(deps, repo)
  const worktrees: DistroWorktreeMoveCheck[] = []
  for (const { entry, link } of linuxLinks) {
    const stopped = await whyNotRunning(deps, distro)
    if (stopped) {
      return stopped
    }
    // Repair is for those on a drive; which ones are is known only once the distro runs.
    if (deps.drivePathOf(distro, link) !== null) {
      continue
    }
    const path = folderOf(link)
    try {
      worktrees.push(
        await checkDistroWorktree(
          {
            runWindowsGit: deps.runWindowsGit,
            runDistroGit: (args, linuxPath) => deps.runDistroGit(distro, args, linuxPath),
            checkDistroFolder: (linuxPath) => deps.checkDistroFolder(distro, linuxPath),
            drivePathOf: (linuxPath) => deps.drivePathOf(distro, linuxPath),
            pickTarget,
            canCreateSymlinks: deps.canCreateSymlinks
          },
          { repoPath: repo.path, entry, path, recordedPaths }
        )
      )
    } catch (error) {
      console.warn('[distro-worktree-move] Could not check a worktree:', error)
      const stopped = await whyNotRunning(deps, distro)
      if (stopped) {
        return stopped
      }
      worktrees.push({ path, canMove: false, blocker: { kind: 'check-failed' } })
    }
  }
  return { outcome: 'checked', distro, worktrees }
}

const folderOf = (link: string): string => link.replace(/\/\.git$/, '')

/** Where a record of any Git's spelling may lie in the distro; null for one on a Windows drive. */
function distroFolderOf(link: string, distro: string): string | null {
  if (isDrivePath(link)) {
    return null
  }
  // A relative link (`worktree.useRelativePaths`) climbs out of the drive's mount to the root.
  const absolute = wslUncPathToLinux(link, distro) ?? link.replace(/^(\.\.\/)+/, '/')
  return folderOf(absolute)
}

async function whyNotRunning(
  deps: DistroWorktreeMovePlanDeps,
  distro: string
): Promise<DistroWorktreeMovePlan | null> {
  const state = await deps.readDistroState(distro)
  return state === 'running'
    ? null
    : { outcome: state === 'stopped' ? 'distro-stopped' : 'distro-unverifiable', distro }
}

/** Free folders by the rule new worktrees follow, each given to one worktree only. */
function targetPicker(
  deps: DistroWorktreeMovePlanDeps,
  repo: Repo
): (name: string) => Promise<{ path: string } | DistroWorktreeMoveBlocker> {
  const given = new Set<string>()
  return async (name) => {
    for (let suffix = 1; suffix <= WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS; suffix += 1) {
      const path = deps.newWorktreePath(repo, getWorktreeCreateCandidate(name, suffix))
      if (!isDrivePath(path) || deps.driveMapsIntoWsl?.(path) === true) {
        return { kind: 'target-not-on-windows-drive' }
      }
      const key = path.toLowerCase()
      if (!given.has(key) && !(await deps.isTaken(repo, path))) {
        given.add(key)
        return { path }
      }
    }
    return { kind: 'no-free-folder' }
  }
}
