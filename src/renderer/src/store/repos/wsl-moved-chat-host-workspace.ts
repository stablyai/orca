/**
 * Where the files of a moved project's old chat are now: the same folder, on the WSL host that took
 * the project over. The chat itself stays on this computer, so only file reads and opens use this.
 */
import {
  wslMovedRepoOfLocalWorktree,
  type WslMovedProject
} from '../../../../shared/wsl-move/wsl-moved-project'
import { wslMappedDrivePathToShare } from '../../../../shared/wsl-move/wsl-mapped-drive-share-path'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import {
  windowsDrivePathToLinux,
  wslUncPathToLinux
} from '../../../../shared/file-access/wsl-paths'
import { isAgentSessionAttachmentStorePath } from '../../../../shared/agent-session/agent-session-attachments'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { rewriteWorktreeIdPath, splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { wslMovedProjectHost } from './wsl-moved-project-host-row'

type MovedHostState = {
  wslMovedProjects?: readonly WslMovedProject[]
  runtimeEnvironments?: readonly PublicKnownRuntimeEnvironment[]
}

export type WslMovedChatHostWorkspace = {
  environment: PublicKnownRuntimeEnvironment
  worktreeId: string
  worktreePath: string
}

/** The moved project whose old workspace this is. A folder's key is the same on both computers. */
export function wslMovedProjectOfChatWorkspace(
  state: MovedHostState,
  workspaceKey: string
): WslMovedProject | null {
  if (!state.wslMovedProjects?.length) {
    return null
  }
  const scope = parseWorkspaceKey(workspaceKey)
  return scope?.type === 'folder'
    ? (state.wslMovedProjects.find(
        ({ kind, id }) => kind === 'folder' && id === scope.folderWorkspaceId
      ) ?? null)
    : wslMovedRepoOfLocalWorktree(state.wslMovedProjects, workspaceKey)
}

/** Null when the workspace has not moved, or its distro's host or its folder there is not known. */
export function wslMovedChatHostWorkspace(
  state: MovedHostState,
  workspaceKey: string
): WslMovedChatHostWorkspace | null {
  const project = wslMovedProjectOfChatWorkspace(state, workspaceKey)
  const environment = project && wslMovedProjectHost(state.runtimeEnvironments ?? [], project)
  if (!project || !environment) {
    return null
  }
  const scope = parseWorkspaceKey(workspaceKey)
  const oldId = scope?.type === 'worktree' ? scope.worktreeId : workspaceKey
  const oldPath =
    project.kind === 'folder' ? project.path : splitWorktreeIdForFilesystem(oldId)?.worktreePath
  const worktreePath = oldPath ? distroPath(project, oldPath) : null
  return worktreePath
    ? {
        environment,
        worktreeId:
          project.kind === 'folder'
            ? workspaceKey
            : rewriteWorktreeIdPath(oldId, () => worktreePath),
        worktreePath
      }
    : null
}

/** A path the moved chat names, as its WSL host reads it; null when the host can't reach it. */
export function wslMovedPathOnHost(project: WslMovedProject, path: string): string | null {
  const windowsPath = /^\/[A-Za-z]:[\\/]/.test(path) ? path.slice(1) : path
  if (!isWindowsAbsolutePathLike(windowsPath)) {
    return path
  }
  // The chat's own attachments stay on this computer with the chat.
  if (isAgentSessionAttachmentStorePath(windowsPath)) {
    return null
  }
  const inDistro = distroPath(project, windowsPath)
  // The project's own letter led into the distro, so without its mapping it is no Windows drive.
  const unknownDrive =
    /^[A-Za-z]:/.test(project.path) &&
    project.path[0].toUpperCase() === windowsPath[0].toUpperCase()
  return inDistro ?? (unknownDrive ? null : windowsDrivePathToLinux(windowsPath))
}

function distroPath(project: WslMovedProject, path: string): string | null {
  const drive = project.mappedDrives?.find(
    ({ letter }) => path[1] === ':' && letter.toUpperCase() === path[0].toUpperCase()
  )
  return wslUncPathToLinux(
    (drive && wslMappedDrivePathToShare(path, drive)) ?? path,
    project.distro
  )
}
