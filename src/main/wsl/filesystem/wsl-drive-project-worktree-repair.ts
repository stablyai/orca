/**
 * Repair for a C:\ project's `wsl-authored-worktrees` blocker, on the user's click only: Git for
 * Windows runs `git worktree repair <path>…` for the repo's `/mnt/<drive>` worktrees, so their
 * links name drive paths it can follow. All or nothing: unless every WSL-written record is a live
 * drive worktree whose `.git` points back at it, nothing is touched. Repair only rewrites each
 * named worktree's `.git` file and its `worktrees/<id>/gitdir`; it never deletes.
 */
import { join, win32 } from 'node:path'
import { toWindowsWslDrivePath } from '../../../shared/file-access/wsl-paths'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  gitTooOldForWorktreeRepair,
  type WslWorktreeRepairBlockedRecord,
  type WslWorktreeRepairResult
} from '../../../shared/wsl-move/wsl-worktree-repair-types'
import {
  checkWorktreeFolder,
  type WorktreeFolderCheck
} from '../../git/worktrees/removal/worktree-git-file-link'
import {
  isForeignLink,
  readWorktreeLinks,
  WorktreeLinksUnreadableError
} from '../../git/worktrees/removal/worktree-prune-guard'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import type { WslDriveProjectDeps } from './wsl-drive-project-windows-git'
import type { DistroFolderAnswer } from './wsl-drive-unc-mounts'

export type WslDriveProjectRepairDeps = Pick<WslDriveProjectDeps, 'runWindowsGit'> & {
  getProjects: () => readonly Pick<Project, 'id' | 'sourceRepoIds'>[]
  getRepos: () => readonly Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>[]
  /** Each record under `<commonDir>/worktrees`: its folder (`entry`) and its `gitdir` link. */
  readWorktreeRecords?: (commonDir: string) => Promise<{ entry: string; link: string }[]>
  /** Whether a worktree folder is there, and the `gitdir:` link in its `.git` file. */
  checkFolder?: (worktreeDir: string) => Promise<WorktreeFolderCheck>
  /** The Windows spelling of a path on a drive the distro says it mounts; else null. Default: `/mnt/<x>`. */
  drivePathOf?: (linuxPath: string) => string | null
  /** Whether the running distro has a folder of its own there, though `drivePath` was worked out. */
  askDistroFolder?: AskDistroFolder
}

export type AskDistroFolder = (linuxPath: string, drivePath: string) => Promise<DistroFolderAnswer>

// Windows paths compare without case or slash style.
const sameWindowsPath = (a: string, b: string): boolean =>
  win32.resolve(a).toLowerCase() === win32.resolve(b).toLowerCase()

/** The records WSL Git wrote: Linux links Git for Windows can't follow. */
async function wslRecords(
  deps: Pick<WslDriveProjectRepairDeps, 'readWorktreeRecords'>,
  commonDir: string
): Promise<{ entry: string; link: string }[]> {
  const read =
    deps.readWorktreeRecords ?? ((dir: string) => readWorktreeLinks(join(dir, 'worktrees')))
  try {
    return (await read(commonDir)).filter(({ link }) => isForeignLink(link, false))
  } catch (error) {
    if (getErrorCode(error) === undefined) {
      throw error
    }
    throw new WorktreeLinksUnreadableError(win32.join(commonDir, 'worktrees'), { cause: error })
  }
}

/** A WSL-written record whose worktree is a live drive folder whose `.git` points back at it. */
export type WslDriveWorktreeRecord = {
  /** `<commonDir>/worktrees/<id>`. */
  entry: string
  /** The record's `gitdir` link, as WSL Git wrote it. */
  link: string
  drivePath: string
  /** The worktree `.git` file's `gitdir:` link. */
  backlink: string
}

/**
 * The drive folder of a record from when its distro still mounted drives at `/mnt`. Only a folder
 * that names this very record by a `/mnt` path proves it; a relative link fits another mount too.
 * Even that may be an old copy: a folder the distro has there now is the record's.
 */
export async function formerDriveWorktree(
  { entry, link }: { entry: string; link: string },
  checkFolder: (worktreeDir: string) => Promise<WorktreeFolderCheck>,
  askDistroFolder: AskDistroFolder
): Promise<Pick<WslDriveWorktreeRecord, 'drivePath' | 'backlink'> | 'unknown' | null> {
  const linuxPath = link.replace(/\/\.git$/, '')
  const drivePath = toWindowsWslDrivePath(linuxPath)
  const folder = drivePath ? await checkFolder(drivePath) : null
  const backlink = folder?.state === 'present' ? folder.link : null
  const back = backlink && toWindowsWslDrivePath(backlink)
  if (!drivePath || !backlink || !back || !sameWindowsPath(back, entry)) {
    return null
  }
  const answer = await askDistroFolder(linuxPath, drivePath)
  return answer === 'unknown' ? answer : answer === 'own' ? null : { drivePath, backlink }
}

async function driveWorktreeOf(
  { entry, link }: { entry: string; link: string },
  checkFolder: (worktreeDir: string) => Promise<WorktreeFolderCheck>,
  drivePathOf: (linuxPath: string) => string | null,
  askDistroFolder: AskDistroFolder | undefined
): Promise<
  Pick<WslDriveWorktreeRecord, 'drivePath' | 'backlink'> | WslWorktreeRepairBlockedRecord['reason']
> {
  // A worktree inside the distro has no drive path Git for Windows can name.
  const linuxPath = link.replace(/\/\.git$/, '')
  const drivePath = drivePathOf(linuxPath)
  const answer = drivePath ? await askDistroFolder?.(linuxPath, drivePath) : 'own'
  if (!drivePath || answer === 'own') {
    return 'out-of-reach'
  }
  if (answer === 'unknown') {
    return 'unreadable'
  }
  const folder = await checkFolder(drivePath)
  if (folder.state !== 'present') {
    return folder.state
  }
  // Its `.git` must point back at this repo's record, not another's.
  const backlink = folder.link
  const back = backlink && (drivePathOf(backlink) ?? win32.resolve(drivePath, backlink))
  return backlink && back && sameWindowsPath(back, entry) ? { drivePath, backlink } : 'other-repo'
}

/** Sorts the repo's WSL-written records into ones Git for Windows can be pointed at and blocked ones. */
export async function checkWslAuthoredWorktreeRecords(
  deps: Pick<
    WslDriveProjectRepairDeps,
    'readWorktreeRecords' | 'checkFolder' | 'drivePathOf' | 'askDistroFolder'
  >,
  commonDir: string
): Promise<{ reachable: WslDriveWorktreeRecord[]; blocked: WslWorktreeRepairBlockedRecord[] }> {
  const { checkFolder = checkWorktreeFolder, drivePathOf = toWindowsWslDrivePath } = deps
  const reachable: WslDriveWorktreeRecord[] = []
  const blocked: WslWorktreeRepairBlockedRecord[] = []
  for (const record of await wslRecords(deps, commonDir)) {
    const found = await driveWorktreeOf(record, checkFolder, drivePathOf, deps.askDistroFolder)
    const formerly =
      typeof found === 'string' && deps.askDistroFolder
        ? await formerDriveWorktree(record, checkFolder, deps.askDistroFolder)
        : null
    // Not told apart, it is neither repaired nor called the distro's own.
    const worktree = formerly === 'unknown' ? 'unreadable' : (formerly ?? found)
    if (typeof worktree === 'string') {
      blocked.push({ path: record.link.replace(/\/\.git$/, ''), reason: worktree })
    } else {
      reachable.push({ ...record, ...worktree })
    }
  }
  return { reachable, blocked }
}

/** Parts the records inside the distro, which have no drive path, from those that stop a Repair. */
export function withoutDistroWorktrees(records: readonly WslWorktreeRepairBlockedRecord[]): {
  blocked: WslWorktreeRepairBlockedRecord[]
  skipped: string[]
} {
  const isInDistro = ({ path, reason }: WslWorktreeRepairBlockedRecord): boolean =>
    path.startsWith('/') && reason === 'out-of-reach'
  return {
    blocked: records.filter((record) => !isInDistro(record)),
    skipped: records.filter(isInDistro).map(({ path }) => path)
  }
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
  const commonDir = win32.resolve(
    repo.path,
    (await deps.runWindowsGit(['rev-parse', '--git-common-dir'], repo.path)).trim()
  )
  const checked = await checkWslAuthoredWorktreeRecords(deps, commonDir)
  const { reachable } = checked
  const { blocked, skipped } = withoutDistroWorktrees(checked.blocked)
  const left = skipped.length > 0 ? { skipped } : {}
  const paths = reachable.map((record) => record.drivePath)
  if (blocked.length > 0) {
    return { outcome: 'blocked', createdBy: 'wsl-git', records: blocked }
  }
  if (paths.length === 0) {
    return { outcome: 'repaired', repaired: 0, ...left }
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
  const remaining = await wslRecords(deps, commonDir)
  if (remaining.some(({ link }) => !skipped.includes(link.replace(/\/\.git$/, '')))) {
    return { outcome: 'failed', detail: 'links-unchanged' }
  }
  return { outcome: 'repaired', repaired: paths.length, ...left }
}
