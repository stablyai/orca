/**
 * Which of a C:\ project's worktrees inside its distro could be made again on the Windows drive.
 * Reads only, and only while the distro runs: a stopped one is reported, never started.
 */
import { join, win32 } from 'node:path'
import { wslUncPathToLinux } from '#shared/file-access/wsl-paths'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type {
  DistroWorktreeMoveBlocker,
  DistroWorktreeMoveCheck,
  DistroWorktreeMovePlan
} from '#shared/wsl-move/distro-worktree-move-types'
import { gitVersionOlderThan } from '#shared/wsl-move/wsl-worktree-repair-types'
import { splitWorktreeId } from '#shared/worktree/id'
import {
  checkWorktreeFolder,
  type WorktreeFolderCheck
} from '../../../git/worktrees/removal/worktree-git-file-link'
import {
  isForeignLink,
  readWorktreeLinks
} from '../../../git/worktrees/removal/worktree-prune-guard'
import {
  getWorktreeCreateCandidate,
  WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS
} from '../../../workspaces/creation/worktree-create-candidates'
import type { WslDistroRunningState } from '../../discovery/wsl-background-distro-gate'
import { formerDriveWorktree, type AskDistroFolder } from '../wsl-drive-project-worktree-repair'
import { windowsGitAvailable, type WslDriveProjectDeps } from '../wsl-drive-project-windows-git'
import { checkDistroWorktree, type DistroWorktreeCheckDeps } from './distro-worktree-move-check'
import { distroGitMessage } from './distro-worktree-read-git'
import { openChatIds, savedCheckouts, type SavedWorktreeState } from './distro-worktree-saved-state'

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
    drivePathOf: (distro: string, linuxPath: string) => string | null | Promise<string | null>
    askDistroFolder: (
      distro: string,
      ...paths: Parameters<AskDistroFolder>
    ) => ReturnType<AskDistroFolder>
    /** Whether a worktree folder on a Windows drive is there, and the link in its `.git` file. */
    checkFolder?: (worktreeDir: string) => Promise<WorktreeFolderCheck>
    /** Each record under `<commonDir>/worktrees`: its folder (`entry`) and its `gitdir` link. */
    readWorktreeRecords?: (commonDir: string) => ReturnType<typeof readWorktreeLinks>
    /** Where the project puts a new Windows worktree of this name. */
    newWorktreePath: (repo: Repo, name: string) => string
    /** Whether something is there, or Orca still owns the path. */
    isTaken: (repo: Repo, path: string) => Promise<boolean>
  }

/** Added `worktree add --reason`. */
const WORKTREE_ADD_REASON_MIN = [2, 33] as const

const isDrivePath = (path: string): boolean => /^[A-Za-z]:[\\/]/.test(path)

type CheckedDistroWorktree = {
  /** All of the project's repos that share its Git folder. */
  repoIds: string[]
  repoPath: string
  /** Its record under the repo's `.git/worktrees`. */
  entry: string
  check: DistroWorktreeMoveCheck
}

export type DistroWorktreeChecks =
  | Exclude<DistroWorktreeMovePlan, { outcome: 'checked' }>
  | {
      outcome: 'checked'
      distro: string
      /** Every worktree the project's records name in the distro, checked or not. */
      recordedPaths: string[]
      worktrees: CheckedDistroWorktree[]
    }

export async function planDistroWorktreeMoves(
  deps: DistroWorktreeMovePlanDeps & {
    /** Every chat Orca saved on this computer, by the workspace it ran in. */
    listChats: () => Promise<
      readonly { sessionId: string; workspaceId: string; name: string | null }[]
    >
    readSavedState: () => SavedWorktreeState
  },
  projectId: string
): Promise<DistroWorktreeMovePlan> {
  const checks = await checkDistroWorktrees(deps, projectId)
  if (checks.outcome !== 'checked') {
    return checks
  }
  const { distro } = checks
  const worktrees = checks.worktrees.map(({ check }) => check)
  const saved = deps.readSavedState()
  const openIds = openChatIds(saved)
  const chats = await deps.listChats().catch((error: unknown) => {
    console.warn('[distro-worktree-move] Could not read the saved chats:', error)
    return null
  })
  return {
    outcome: 'checked',
    distro,
    worktrees,
    chats:
      chats?.flatMap(({ sessionId, workspaceId, name }) => {
        const id = splitWorktreeId(workspaceId)
        const path = id && wslUncPathToLinux(id.worktreePath, distro)
        return path &&
          checks.worktrees.some(
            ({ repoIds, check }) => repoIds.includes(id.repoId) && check.path === path
          )
          ? [{ path, name, isOpen: openIds.has(sessionId) }]
          : []
      }) ?? null,
    nestedCheckouts: [...new Set(savedCheckouts(saved, distro))].filter((checkout) =>
      worktrees.some(({ path }) => checkout.startsWith(`${path}/`))
    )
  }
}

/**
 * Every worktree of the project in its distro. `confirmed`: the Windows folder a worktree was
 * confirmed with. `only`: just this one.
 */
export async function checkDistroWorktrees(
  deps: DistroWorktreeMovePlanDeps,
  projectId: string,
  confirmed: ReadonlyMap<string, string> = new Map(),
  only?: string
): Promise<DistroWorktreeChecks> {
  const project = deps.getProjects().find((entry) => entry.id === projectId)
  const runtime = project && deps.resolveRuntime(project)
  const repos = deps
    .getRepos()
    .filter(
      (repo) =>
        project?.sourceRepoIds.includes(repo.id) &&
        !isFolderRepo(repo) &&
        getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
    )
  if (
    repos.length === 0 ||
    repos.some(({ path }) => !isDrivePath(path) || deps.driveMapsIntoWsl?.(path) === true) ||
    runtime?.status !== 'resolved' ||
    runtime.runtime.kind !== 'wsl'
  ) {
    return { outcome: 'not-applicable' }
  }
  const { distro } = runtime.runtime
  const recordedPaths: string[] = []
  const worktrees: CheckedDistroWorktree[] = []
  const pickTarget = targetPicker(deps)
  // A checkout and its main one can both be repos of the project, with the same worktrees.
  const byGitFolder = new Map<string, { repo: Repo; repoIds: string[]; commonDir: string }>()
  for (const repo of repos) {
    if (!(await windowsGitAvailable(deps.runWindowsGit, repo.path))) {
      return { outcome: 'windows-git-missing' }
    }
    const commonDir = win32.resolve(
      repo.path,
      (await deps.runWindowsGit(['rev-parse', '--git-common-dir'], repo.path)).trim()
    )
    const known = byGitFolder.get(commonDir.toLowerCase())
    if (known) {
      known.repoIds.push(repo.id)
    } else {
      byGitFolder.set(commonDir.toLowerCase(), { repo, repoIds: [repo.id], commonDir })
    }
  }
  for (const { repo, repoIds, commonDir } of byGitFolder.values()) {
    const checks = await checkRepo(deps, { repo, repoIds, commonDir }, distro, {
      only,
      pickTarget: (name, path) => pickTarget(repo, name, confirmed.get(path))
    })
    if ('outcome' in checks) {
      return checks
    }
    recordedPaths.push(...checks.recordedPaths)
    worktrees.push(...checks.worktrees)
  }
  if (worktrees.length > 0) {
    const version = gitVersionOlderThan(
      await deps.runWindowsGit(['--version'], repos[0].path),
      WORKTREE_ADD_REASON_MIN
    )
    if (version) {
      return { outcome: 'windows-git-too-old', version }
    }
  }
  return { outcome: 'checked', distro, recordedPaths, worktrees }
}

async function checkRepo(
  deps: DistroWorktreeMovePlanDeps,
  { repo, repoIds, commonDir }: { repo: Repo; repoIds: string[]; commonDir: string },
  distro: string,
  options: {
    only: string | undefined
    pickTarget: (
      name: string,
      path: string
    ) => Promise<{ path: string } | DistroWorktreeMoveBlocker>
  }
): Promise<
  | Exclude<DistroWorktreeMovePlan, { outcome: 'checked' }>
  | { recordedPaths: string[]; worktrees: CheckedDistroWorktree[] }
> {
  const readRecords =
    deps.readWorktreeRecords ?? ((dir: string) => readWorktreeLinks(join(dir, 'worktrees')))
  let records: Awaited<ReturnType<typeof readRecords>>
  try {
    records = await readRecords(commonDir)
  } catch (error) {
    console.warn('[distro-worktree-move] Could not read the worktree records:', error)
    return { outcome: 'records-unreadable' }
  }
  const recordedPaths = records.flatMap(({ link }) => distroFolderOf(link, distro) ?? [])
  const worktrees: CheckedDistroWorktree[] = []
  for (const { entry, link } of records) {
    const path = folderOf(link)
    if (!isForeignLink(link, false) || (options.only !== undefined && options.only !== path)) {
      continue
    }
    const stopped = await whyNotRunning(deps, distro)
    if (stopped) {
      return stopped
    }
    // Repair is for those on a drive; which ones are is known only once the distro runs.
    if (await isOnDrive(deps, distro, { entry, link })) {
      continue
    }
    let check: DistroWorktreeMoveCheck
    try {
      check = await checkDistroWorktree(
        {
          runWindowsGit: deps.runWindowsGit,
          runDistroGit: (args, linuxPath) => deps.runDistroGit(distro, args, linuxPath),
          checkDistroFolder: (linuxPath) => deps.checkDistroFolder(distro, linuxPath),
          drivePathOf: (linuxPath) => deps.drivePathOf(distro, linuxPath),
          pickTarget: (name) => options.pickTarget(name, path),
          canCreateSymlinks: deps.canCreateSymlinks
        },
        { repoPath: repo.path, entry, path, recordedPaths }
      )
    } catch (error) {
      console.warn('[distro-worktree-move] Could not check a worktree:', error)
      const stoppedMeanwhile = await whyNotRunning(deps, distro)
      if (stoppedMeanwhile) {
        return stoppedMeanwhile
      }
      const gitMessage = distroGitMessage(error)
      check = {
        path,
        canMove: false,
        blocker: { kind: 'check-failed', ...(gitMessage && { gitMessage }) }
      }
    }
    worktrees.push({ repoIds, repoPath: repo.path, entry, check })
  }
  return { recordedPaths, worktrees }
}

/** Throws when the distro can't tell: calling it either would be a claim, and it may be in use. */
async function isOnDrive(
  deps: DistroWorktreeMovePlanDeps,
  distro: string,
  record: { entry: string; link: string }
): Promise<boolean> {
  const ask: AskDistroFolder = async (...paths) => {
    const answer = await deps.askDistroFolder(distro, ...paths)
    if (answer === 'unknown') {
      throw new Error(`distro_worktree_place_unknown: ${paths[0]}`)
    }
    return answer
  }
  const path = folderOf(record.link)
  const drivePath = await deps.drivePathOf(distro, path)
  return (
    (drivePath !== null && (await ask(path, drivePath)) === 'not-own') ||
    (await formerDriveWorktree(record, driveFolderCheck(deps), ask)) !== null
  )
}

/** A drive mapped into a distro is never read: it would start that distro. */
const driveFolderCheck =
  ({ checkFolder = checkWorktreeFolder, driveMapsIntoWsl }: DistroWorktreeMovePlanDeps) =>
  async (path: string): Promise<WorktreeFolderCheck> =>
    driveMapsIntoWsl?.(path) === true ? { state: 'unreadable' } : checkFolder(path)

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
): Promise<Exclude<DistroWorktreeMovePlan, { outcome: 'checked' }> | null> {
  const state = await deps.readDistroState(distro)
  return state === 'running'
    ? null
    : { outcome: state === 'stopped' ? 'distro-stopped' : 'distro-unverifiable', distro }
}

/** Free folders by the rule new worktrees follow, each given to one worktree only. */
function targetPicker(
  deps: DistroWorktreeMovePlanDeps
): (
  repo: Repo,
  name: string,
  wanted?: string
) => Promise<{ path: string } | DistroWorktreeMoveBlocker> {
  const given = new Set<string>()
  return async (repo, name, wanted) => {
    for (let suffix = 1; suffix <= WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS; suffix += 1) {
      const path = deps.newWorktreePath(repo, getWorktreeCreateCandidate(name, suffix))
      if (!isDrivePath(path) || deps.driveMapsIntoWsl?.(path) === true) {
        return { kind: 'target-not-on-windows-drive' }
      }
      if (wanted !== undefined && path !== wanted) {
        continue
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
