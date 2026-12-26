/**
 * Workspaces of a distro's project that sit on a Windows drive. Their ids say `C:\trees\wt`, while
 * the host lists the same folder under the distro's mount (`/mnt/c/trees/wt`), so the move carries
 * them under the path the distro's own Git lists. One Git no longer lists keeps its saved copy here,
 * and so does one on another share (`\\nas\…`, another distro), which the host can never open.
 */
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { toWindowsWslPath, toWindowsWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import {
  isShareOutsideWslDistro,
  wslMappedDriveOf,
  wslMoveSourcePathToLinux,
  type WslMappedDrive,
  type WslMoveDriveFolder
} from '../../../../shared/wsl-move/wsl-mapped-drive-paths'
import type { WslMoveRefusedProject } from '../../../../shared/wsl-move/wsl-move-driver-types'
import { getPersistedWorktreeOwnerId } from '../../restoring-sessions/session-worktree-ownership'
import { isLocalWslMoveRow } from '../quiescence/wsl-move-scope-guard'

/** A folder that stays here while the distro's Git still lists it, so the host can show it later. */
export type WslMoveStayingFolder = { repoId: string; folder: string; linuxPath: string }

export type WslMoveSessionTabs = Pick<
  WorkspaceSessionState,
  'unifiedTabs' | 'tabsByWorktree' | 'openFilesByWorktree' | 'browserTabsByWorktree'
>

/** One look inside the running distro: its Git's worktrees, and where it mounts the drives asked for. */
export type WslGuestWorktrees = {
  worktrees: readonly { path: string; exists: boolean }[]
  /** By upper-case letter; a drive the distro doesn't mount is absent. */
  mounts: ReadonlyMap<string, string>
}

export type WslMoveDriveWorkspacePorts = {
  /** Every worktree id the profile saved anything for. */
  savedWorktreeIds: () => readonly string[]
  /** Null when the distro stopped, Git failed or the time ran out. Never starts the distro. */
  guestWorktrees: (
    distro: string,
    linuxRepoPath: string,
    driveLetters: readonly string[]
  ) => Promise<WslGuestWorktrees | null>
  /** Whether this computer sees the folder; an unanswered look counts as there. */
  windowsFolderExists: (path: string) => Promise<boolean>
}

export type WslMoveProjectDriveWorkspaces =
  | {
      refusal: Pick<WslMoveRefusedProject, 'outsideWorkspaces'> & {
        reason: 'git-unreadable' | 'outside-workspace-tabs'
      }
    }
  | {
      /** Its carried workspaces on a Windows drive. */
      driveFolders: WslMoveDriveFolder[]
      /** Saved under a path the host won't list; their rows stay here. */
      unmovedPaths: string[]
      stayingFolders?: Omit<WslMoveStayingFolder, 'repoId'>[]
      /** Every path looked at, so tabs opened in another one since show up before the commit. */
      settledPaths: string[]
    }

/** By repo id; a project with no workspace outside the distro has no entry. */
export type WslMoveDriveWorkspaces = ReadonlyMap<string, WslMoveProjectDriveWorkspaces>

const REPOS_AT_ONCE = 4

const isDrivePath = (path: string): boolean => /^[A-Za-z]:[\\/]/.test(path)
const withForwardSlashes = (path: string): string => path.replace(/\\/g, '/')

/** Paths by repo of the saved workspaces the filter keeps. */
function pathsByRepo(
  worktreeIds: Iterable<string>,
  keeps: (path: string) => boolean
): Map<string, string[]> {
  const byRepo = new Map<string, Set<string>>()
  for (const id of worktreeIds) {
    const parsed = splitWorktreeIdForFilesystem(id)
    if (parsed?.worktreePath && keeps(parsed.worktreePath)) {
      byRepo.set(parsed.repoId, (byRepo.get(parsed.repoId) ?? new Set()).add(parsed.worktreePath))
    }
  }
  return new Map([...byRepo].map(([repoId, paths]) => [repoId, [...paths].sort()]))
}

/** Each repo's workspaces outside the distro with a terminal, file or browser tab. Chats stay here anyway. */
export function wslMoveOpenOutsidePaths(
  session: WslMoveSessionTabs,
  distro: string,
  mappedDrives: readonly WslMappedDrive[]
): Map<string, string[]> {
  const ids = new Set<string>()
  const add = (key: string): void => {
    const id = getPersistedWorktreeOwnerId(key)
    if (id) {
      ids.add(id)
    }
  }
  for (const [key, tabs] of Object.entries(session.unifiedTabs ?? {})) {
    if (tabs.some((tab) => tab.contentType !== 'agent-session')) {
      add(key)
    }
  }
  for (const rows of [
    session.tabsByWorktree,
    session.openFilesByWorktree,
    session.browserTabsByWorktree
  ]) {
    for (const [key, tabs] of Object.entries(rows ?? {})) {
      if (tabs.length > 0) {
        add(key)
      }
    }
  }
  return pathsByRepo(
    ids,
    (path) =>
      (isDrivePath(path) && wslMappedDriveOf(path, mappedDrives) === null) ||
      isShareOutsideWslDistro(path, distro)
  )
}

export async function readWslMoveDriveWorkspaces(
  ports: WslMoveDriveWorkspacePorts | undefined,
  repos: readonly Repo[],
  savedTabs: () => WslMoveSessionTabs,
  distro: string,
  mappedDrives: readonly WslMappedDrive[]
): Promise<WslMoveDriveWorkspaces> {
  if (!ports) {
    return new Map()
  }
  const saved = pathsByRepo(ports.savedWorktreeIds(), () => true)
  const affected = repos.flatMap((repo) => {
    const linuxPath = wslMoveSourcePathToLinux(repo.path, distro, mappedDrives)
    const paths = saved.get(repo.id) ?? []
    const onDrive = paths.filter(
      (path) => isDrivePath(path) && wslMappedDriveOf(path, mappedDrives) === null
    )
    const onShare = paths.filter((path) => isShareOutsideWslDistro(path, distro))
    return isLocalWslMoveRow(repo) &&
      !repo.orcadRetained &&
      linuxPath &&
      onDrive.length + onShare.length > 0
      ? [{ repo, linuxPath, paths, onDrive, onShare }]
      : []
  })
  if (affected.length === 0) {
    return new Map()
  }
  const open = wslMoveOpenOutsidePaths(savedTabs(), distro, mappedDrives)
  return new Map(
    await mapWithConcurrency(
      affected,
      REPOS_AT_ONCE,
      async ({
        repo,
        linuxPath,
        paths,
        onDrive,
        onShare
      }): Promise<readonly [string, WslMoveProjectDriveWorkspaces]> => {
        // A plain folder lists no worktrees, so nobody can open these any more.
        if (isFolderRepo(repo)) {
          const here = [...onDrive, ...onShare].sort()
          return [repo.id, { driveFolders: [], unmovedPaths: here, settledPaths: here }]
        }
        const openPaths = new Set(open.get(repo.id))
        // Shares are never looked at: a read could start another distro, or hang on one that is gone.
        if (onDrive.length === 0) {
          return [repo.id, { driveFolders: [], unmovedPaths: onShare, settledPaths: onShare }]
        }
        const letters = [...new Set(onDrive.map((path) => path[0].toUpperCase()))].sort()
        const guest = await ports.guestWorktrees(distro, linuxPath, letters).catch(() => null)
        const settled: WslMoveProjectDriveWorkspaces = guest
          ? await settleDriveWorkspaces(ports, guest, {
              distro,
              mappedDrives,
              paths,
              onDrive,
              onShare,
              openPaths,
              // Git for Windows spells drive paths with `/`, and Orca follows it for a drive project.
              shownPath: (linux) =>
                isDrivePath(repo.path)
                  ? withForwardSlashes(toWindowsWslPath(linux, distro))
                  : toWindowsWslPath(linux, distro)
            })
          : { refusal: { reason: 'git-unreadable' } }
        return [repo.id, settled]
      }
    )
  )
}

async function settleDriveWorkspaces(
  ports: WslMoveDriveWorkspacePorts,
  guest: WslGuestWorktrees,
  project: {
    distro: string
    mappedDrives: readonly WslMappedDrive[]
    paths: readonly string[]
    onDrive: readonly string[]
    onShare: readonly string[]
    openPaths: ReadonlySet<string>
    shownPath: (linuxPath: string) => string
  }
): Promise<WslMoveProjectDriveWorkspaces> {
  const { distro, openPaths, shownPath } = project
  const mounted = [...guest.mounts].map(([letter, mount]) => ({
    letter,
    share: toWindowsWslUncPath(mount, distro)
  }))
  const toLinux = (path: string): string | null =>
    wslMoveSourcePathToLinux(path, distro, [...project.mappedDrives, ...mounted])
  const reachable = new Set(guest.worktrees.filter((row) => row.exists).map((row) => row.path))
  const missingShown = new Map(
    guest.worktrees
      .filter((row) => !row.exists)
      .map((row) => [withForwardSlashes(toWindowsWslPath(row.path, distro)), row.path])
  )
  const spellingsOf = Map.groupBy(project.paths, toLinux)
  const carried = new Map<string, string>()
  const unmoved = new Set(project.onShare)
  const stayingFolders: Omit<WslMoveStayingFolder, 'repoId'>[] = []
  const unreachable: string[] = []
  const settled = new Set([...project.onDrive, ...project.onShare])
  for (const path of project.onDrive) {
    const linux = toLinux(path)
    if (linux && reachable.has(linux)) {
      // One folder saved under several spellings: the one Orca shows names the rest.
      const spellings = spellingsOf.get(linux) ?? [path]
      const shown = shownPath(linux)
      const chosen =
        spellings.find((other) => other === shown) ??
        spellings.find((other) => openPaths.has(other)) ??
        spellings[0]
      // The export folds the other spellings into this one; only its drive folder needs a rewrite.
      carried.set(linux, isDrivePath(chosen) ? chosen : path)
      continue
    }
    unmoved.add(path)
    // Git still lists the folder but the distro can't see it: its drive isn't mounted there.
    const listedAs = missingShown.get(withForwardSlashes(path))
    if (listedAs) {
      stayingFolders.push({ folder: path, linuxPath: listedAs })
      if (!openPaths.has(path)) {
        settled.delete(path)
      } else if (await ports.windowsFolderExists(path)) {
        unreachable.push(path)
      }
    }
  }
  if (unreachable.length > 0) {
    return { refusal: { reason: 'outside-workspace-tabs', outsideWorkspaces: unreachable } }
  }
  return {
    driveFolders: [...carried.values()]
      .filter(isDrivePath)
      .sort()
      .flatMap((folder) =>
        mounted
          .filter(({ letter }) => letter === folder[0].toUpperCase())
          .map((drive) => ({ ...drive, folder }))
      ),
    unmovedPaths: [...unmoved].sort(),
    stayingFolders,
    settledPaths: [...settled]
  }
}

/** The moving projects' part of a plan. */
export function wslMovePlannedDriveWorkspaces(
  workspaces: WslMoveDriveWorkspaces,
  repoIds: readonly string[]
): {
  driveFolders: WslMoveDriveFolder[]
  unmovedPaths: string[]
  stayingFolders: WslMoveStayingFolder[]
} {
  const driveFolders: WslMoveDriveFolder[] = []
  const stayingFolders: WslMoveStayingFolder[] = []
  const unmovedPaths = new Set<string>()
  for (const repoId of repoIds) {
    const project = workspaces.get(repoId)
    if (project && 'driveFolders' in project) {
      driveFolders.push(...project.driveFolders)
      project.unmovedPaths.forEach((path) => unmovedPaths.add(path))
      project.stayingFolders?.forEach((row) => stayingFolders.push({ repoId, ...row }))
    }
  }
  return { driveFolders, unmovedPaths: [...unmovedPaths].sort(), stayingFolders }
}

export function settledWslMoveDrivePaths(
  workspaces: WslMoveDriveWorkspaces
): Map<string, readonly string[]> {
  return new Map(
    [...workspaces].map(([id, project]) => [
      id,
      'settledPaths' in project ? project.settledPaths : []
    ])
  )
}

/** Whether a moving project has tabs in a workspace outside the distro the plan never settled. */
export function hasUnsettledWslMoveDriveTabs(
  savedTabs: WslMoveSessionTabs,
  distro: string,
  mappedDrives: readonly WslMappedDrive[],
  repoIds: readonly string[],
  settled: ReadonlyMap<string, readonly string[]> = new Map()
): boolean {
  const open = wslMoveOpenOutsidePaths(savedTabs, distro, mappedDrives)
  return repoIds.some((id) =>
    (open.get(id) ?? []).some((path) => !(settled.get(id) ?? []).includes(path))
  )
}
