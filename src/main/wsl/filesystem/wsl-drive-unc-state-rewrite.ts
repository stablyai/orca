/**
 * The profile state of UNC Windows-drive projects converted to their drive paths: each field
 * that can name one is re-keyed by wsl-drive-unc-identity-rewrite.ts, and the projects switch to
 * Git for Windows with their terminals still in the distro. Pure; the caller writes the result.
 */
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { LocalWindowsRuntimePreference } from '../../../shared/execution-host/project-runtime-preference'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { wslMoveDriveLetterOf } from '../../persistence/moving-wsl-projects/manifest-scope/wsl-move-mapped-drives'
import {
  isLocalFolderWorkspace,
  isLocalRepo,
  isOtherHostsRepoId
} from './wsl-drive-unc-project-scope'
import { wslUncDrivePathToWindows } from '../../../shared/file-access/wsl-paths'
import { windowsDrivePathMap } from './rekey-path-map'
import { collectRewriteRoots, rekeySavedState, type SavedStateRekey } from './saved-state-rekey'

export type WslDriveUncStateScope = {
  distro: string
  repoIds: readonly string[]
  folderWorkspaceIds: readonly string[]
}

/** Unchanged fields keep their reference, so only the domains that changed are written. */
export function rewriteWslDriveUncState(
  saved: PersistedState,
  scope: WslDriveUncStateScope
): SavedStateRekey {
  const { state, worktreeIds } = rekeySavedState(saved, scope, (folders) =>
    windowsDrivePathMap(scope.distro, folders)
  )
  const repoIds = new Set(scope.repoIds)
  const folderWorkspaceIds = new Set(scope.folderWorkspaceIds)
  const projects = sameIfUnchanged(
    state.projects,
    withWindowsGit(state.projects, state.repos, repoIds, scope.distro)
  )
  const next = { ...state, projects }
  next.projectGroups = sameIfUnchanged(
    next.projectGroups,
    withConvertedGroupFolders(next, repoIds, folderWorkspaceIds, scope.distro)
  )
  return { state: next, worktreeIds }
}

/** Keeps the original array when no row changed, so an unchanged field is not written. */
function sameIfUnchanged<T>(before: T[], after: T[]): T[] {
  return after.every((row, index) => row === before[index]) ? before : after
}

/** The folders whose bare paths a conversion of this scope rewrites. */
export function wslDriveUncRewriteRoots(
  saved: PersistedState,
  scope: WslDriveUncStateScope
): string[] {
  return collectRewriteRoots(saved, scope, (folders) => windowsDrivePathMap(scope.distro, folders))
    .roots
}

/**
 * The projects of the converted repos run Orca's Git on Windows. Terminals stay where they ran:
 * a project inferred its distro from the UNC path, which the drive path no longer carries.
 */
export function withWindowsGit(
  projects: Project[],
  repos: readonly Repo[],
  repoIds: ReadonlySet<string>,
  distro: string
): Project[] {
  // Another host's repo never follows this computer's runtime, so it neither converts nor splits.
  return projects.map((project) => {
    if (!project.sourceRepoIds.some((id) => repoIds.has(id))) {
      return project
    }
    if (!project.sourceRepoIds.every((id) => repoIds.has(id) || isOtherHostsRepoId(repos, id))) {
      throw new Error('wsl_drive_unc_project_split')
    }
    const preference = windowsGitPreference(project.localWindowsRuntimePreference, distro)
    return preference ? { ...project, localWindowsRuntimePreference: preference } : project
  })
}

function windowsGitPreference(
  current: LocalWindowsRuntimePreference | undefined,
  distro: string
): LocalWindowsRuntimePreference | null {
  if (current?.kind === 'windows-host') {
    // Windows shells already; Orca's Git runs on Windows with them.
    return null
  }
  if (current?.kind === 'wsl') {
    return current.git === 'windows-host' ? null : { ...current, git: 'windows-host' }
  }
  return { kind: 'wsl', distro, git: 'windows-host' }
}

/**
 * A group's folder converts with the last of its projects, whichever pass the others converted in:
 * left behind, it would name a WSL folder that no remaining project can convert.
 */
function withConvertedGroupFolders(
  /** Already rewritten, so a project converted by any pass is at its drive path. */
  state: PersistedState,
  repoIds: ReadonlySet<string>,
  folderWorkspaceIds: ReadonlySet<string>,
  distro: string
): PersistedState['projectGroups'] {
  return state.projectGroups.map((group) => {
    const parentPath = group.parentPath && wslUncDrivePathToWindows(group.parentPath, distro)
    if (!parentPath) {
      return group
    }
    const repos = state.repos.filter((repo) => repo.projectGroupId === group.id)
    const folders = state.folderWorkspaces.filter((folder) => folder.projectGroupId === group.id)
    const convertsNow =
      repos.some((repo) => repoIds.has(repo.id)) ||
      folders.some((folder) => folderWorkspaceIds.has(folder.id))
    return convertsNow &&
      repos.every((repo) => isLocalRepo(repo) && wslMoveDriveLetterOf(repo.path)) &&
      folders.every(
        (folder) => isLocalFolderWorkspace(state, folder) && wslMoveDriveLetterOf(folder.folderPath)
      )
      ? { ...group, parentPath }
      : group
  })
}
