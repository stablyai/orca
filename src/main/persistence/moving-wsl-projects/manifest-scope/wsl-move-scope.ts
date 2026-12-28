// Move local repos/folders only when every path stays in one distro outside Windows drive mounts.
import { posix } from 'node:path'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { resolveFolderWorkspaceHost } from '#shared/folder-workspaces/folder-workspace-execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { Repo } from '#shared/repository/repo-types'
import type { WslMoveRefusedProject } from '#shared/wsl-move/wsl-move-driver-types'
import { isDrvfsLinuxPath, toWindowsWslDrivePath } from '#shared/file-access/wsl-paths'
import {
  wslMoveMappedRepoPaths,
  wslMoveOutsideFolders
} from '#shared/wsl-move/wsl-move-repo-folders'
import {
  wslMoveSourcePathToLinux,
  type WslMappedDrive
} from '#shared/wsl-move/wsl-mapped-drive-paths'

export type WslMoveScopeRefusal =
  /** Distro access does not make Windows-drive projects Linux-owned. */
  | 'windows-drive'
  | 'mixed-locations'
  | 'not-local'
  /** Worktree records Git for Windows wrote: the host's Git can't follow their links. */
  | 'windows-git-worktrees'
  /** Its own `.git` file names a Windows path (a worktree or separate Git folder). */
  | 'windows-git-dir'
  /** Its Git records couldn't be read in time, so they couldn't be checked. */
  | 'git-unreadable'
  /** Windows didn't say where its drive letter points just now. */
  | 'mapped-drive-unverifiable'
  /** Its folder is already a different project on the host, which would refuse the whole move. */
  | 'host-path-conflict'
  /** Another project of the same move names its folder first (a UNC path and a mapped drive). */
  | 'move-path-duplicate'
  /** Some of its saved state can't be exported (wsl-move-driver-blocked-projects). */
  | 'saved-state-blocked'
  /** As above, for it or a project one of its automations also runs in. */
  | 'shared-automation-blocked'
  /** Its saved state exports alone, but not beside a project that moves. */
  | 'saved-state-clash'
  /** Open tabs in a Windows-drive workspace that exists here but the distro can't reach. */
  | 'outside-workspace-tabs'
  /** A copied distro has no such folder (wsl-move-missing-folders). */
  | 'folder-not-in-distro'

/** What the move learned about mapped drives before scoping. */
export type WslMoveScopeDrives = {
  mappedDrives?: readonly WslMappedDrive[]
  /** Mapped-drive repos the host's Git can't take (wsl-move-windows-git-worktrees). */
  windowsGitRefusals?: ReadonlyMap<string, WslMoveScopeRefusal>
  /** Letters Windows didn't answer for that may map into this distro. */
  unverifiableLetters?: readonly string[]
  /** Letters whose lookup hasn't finished: a Worktree location there waits for the answer. */
  pendingLetters?: readonly string[]
}

export type WslMoveScope = {
  repoIds: string[]
  folderWorkspaceIds: string[]
  refused: (WslMoveRefusedProject & { reason: WslMoveScopeRefusal })[]
}

export type WslMoveScopeState = {
  repos: readonly Repo[]
  folderWorkspaces: readonly FolderWorkspace[]
  projectGroups: readonly ProjectGroup[]
  /** The distro whose Git makes a repo's worktrees; undefined for Git for Windows. */
  gitDistroOf?: (repo: Repo) => string | undefined
}

/** Null for a folder that isn't on a Windows drive the distro mounts. */
function drivePathOf(linux: string | null): string | null {
  return (
    linux &&
    toWindowsWslDrivePath(linux.replace(/^\/mnt\/[A-Z](?=\/|$)/i, (mount) => mount.toLowerCase()))
  )
}

export function collectWslMoveScope(
  state: WslMoveScopeState,
  distro: string,
  drives: WslMoveScopeDrives = {}
): WslMoveScope {
  const scope: WslMoveScope = { repoIds: [], folderWorkspaceIds: [], refused: [] }
  const mappedDrives = drives.mappedDrives ?? []
  const toLinux = (path: string): string | null =>
    wslMoveSourcePathToLinux(path, distro, mappedDrives)
  // Listed, not dropped: the drive may well map here, so the user should check it again.
  const onLetter = (path: string, letters: readonly string[] | undefined): boolean =>
    letters?.includes(/^([A-Za-z]):[\\/]/.exec(path)?.[1].toUpperCase() ?? '') ?? false
  const unverifiable = (path: string): boolean => onLetter(path, drives.unverifiableLetters)
  const pending = (path: string): boolean => onLetter(path, drives.pendingLetters)
  const outsideRefusal = (
    repo: Repo
  ): Omit<WslMoveScope['refused'][number], 'kind' | 'id'> | null => {
    const outside = wslMoveOutsideFolders(repo, distro, mappedDrives, state.gitDistroOf?.(repo))
    const folders = outside?.folders.filter((path) => !unverifiable(path)) ?? []
    const base = outside?.worktreeLocation
    const worktreeLocation = base && !pending(base) ? base : undefined
    if (!worktreeLocation && folders.length === 0) {
      return outside?.folders.length || pending(repo.worktreeBasePath ?? '')
        ? { reason: 'mapped-drive-unverifiable' }
        : null
    }
    // Changing the setting is enough when nothing else is outside, so the host isn't offered then.
    const hostPath = folders.length > 0 ? toLinux(repo.path) : null
    return {
      reason: 'mixed-locations',
      outsideFolders: {
        ...(worktreeLocation ? { worktreeLocation } : {}),
        // As the user knows it: `/mnt/c/x` is `C:\x`.
        folders: [...new Set(folders.map((path) => drivePathOf(toLinux(path)) ?? path))]
      },
      ...(hostPath ? { hostPath } : {})
    }
  }
  for (const repo of state.repos) {
    const paths = wslMoveMappedRepoPaths(repo, mappedDrives)
    const local = getRepoExecutionHostId(repo) === 'local'
    const git = drives.windowsGitRefusals?.get(repo.id)
    // Git's reason holds whatever the drive does now: it is what the user must fix.
    if (local && (git === 'windows-git-worktrees' || git === 'windows-git-dir')) {
      scope.refused.push({ kind: 'repo', id: repo.id, reason: git })
      continue
    }
    if (local && unverifiable(repo.path)) {
      scope.refused.push({ kind: 'repo', id: repo.id, reason: 'mapped-drive-unverifiable' })
      continue
    }
    // Partly in-distro repos must refuse visibly rather than disappear from the preview.
    if (!paths.some((path) => toLinux(path) !== null)) {
      continue
    }
    const { worktreeBasePath: _location, ...folders } = repo
    const own = refusalFor(wslMoveMappedRepoPaths(folders, mappedDrives), toLinux, !local)
    const outside = own === null || own === 'mixed-locations' ? outsideRefusal(repo) : null
    const reason = own ?? git ?? null
    if (outside) {
      scope.refused.push({ kind: 'repo', id: repo.id, ...outside })
    } else if (reason) {
      scope.refused.push({ kind: 'repo', id: repo.id, reason })
    } else {
      scope.repoIds.push(repo.id)
    }
  }
  const hostState = {
    repos: [...state.repos],
    projectGroups: [...state.projectGroups]
  }
  for (const workspace of state.folderWorkspaces) {
    // Isolate this row: other hosts may reuse the same folder ID.
    const remote =
      resolveFolderWorkspaceHost({ ...hostState, folderWorkspaces: [workspace] }, workspace.id)
        .kind !== 'local'
    if (toLinux(workspace.folderPath) === null && (remote || !unverifiable(workspace.folderPath))) {
      continue
    }
    const reason = unverifiable(workspace.folderPath)
      ? 'mapped-drive-unverifiable'
      : refusalFor([workspace.folderPath], toLinux, remote)
    if (reason) {
      scope.refused.push({ kind: 'folder-workspace', id: workspace.id, reason })
    } else {
      scope.folderWorkspaceIds.push(workspace.id)
    }
  }
  return scope
}

function refusalFor(
  paths: readonly string[],
  toLinux: (path: string) => string | null,
  remote: boolean
): WslMoveScopeRefusal | null {
  if (remote) {
    return 'not-local'
  }
  const own = toLinux(paths[0])
  // Its drive path is its way back, wherever its other folders are.
  if (own !== null && isDrvfsLinuxPath(own.toLowerCase())) {
    return 'windows-drive'
  }
  const linuxPaths: string[] = []
  for (const path of paths) {
    const linux = toLinux(path)
    if (linux === null) {
      return 'mixed-locations'
    }
    linuxPaths.push(posix.normalize(linux.replace(/\\/g, '/')))
  }
  // It has no drive path of its own to open at. Windows folds the /mnt/<drive> UNC tail case-insensitively.
  return linuxPaths.some((path) => isDrvfsLinuxPath(path.toLowerCase())) ? 'mixed-locations' : null
}
