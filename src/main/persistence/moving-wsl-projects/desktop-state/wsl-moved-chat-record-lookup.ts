// Synchronous reads of the moved-chat record for runtime paths that once found a moved project by its retained row.
import type { WslMovedProject } from '../../../../shared/wsl-move/wsl-moved-project'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import {
  toWslDistroUncPath,
  type WslMappedDrive
} from '../../../../shared/wsl-move/wsl-mapped-drive-paths'
import { wslMappedDriveLetterForCheck } from '../../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import {
  isLocalWslMoveRow,
  isWslMoveFenceReadable,
  isWslMoveProjectSessionFrozen,
  readableWslMoveFence,
  wslMoveHostDistro,
  wslMoveProjectRefForWorkspace,
  type WslMoveProjectRef
} from '../quiescence/wsl-move-scope-guard'
import { mayBeInWslWithoutLookup } from '../quiescence/wsl-move-unread-journal-folders'

// The record as last read or written; empty until the startup load or the first listing.
let known: readonly WslMovedProject[] = []
let recordReadable = false

export function rememberWslMovedChatRecord(projects: readonly WslMovedProject[]): void {
  known = projects
  recordReadable = true
}

export function markWslMovedChatRecordUnreadable(): void {
  recordReadable = false
}

export function isWslMovedChatRecordReadable(): boolean {
  return recordReadable
}

/**
 * Whether the record and journal can prove an id outside the catalog names no moved repo or folder.
 * False before the load or while either is unreadable: load sweeps must spare such ids then.
 */
export function canProveRepoIdsNotWslMoved(): boolean {
  return recordReadable && isWslMoveFenceReadable()
}

type HostedRow = { id: string; connectionId?: string | null; executionHostId?: string | null }
export type WslMovedChatRowStore = {
  getRepos: () => readonly HostedRow[]
  getFolderWorkspaces?: () => readonly HostedRow[]
}

/** The recorded project `ref` names while a readable journal still calls it host-owned (fail closed otherwise). */
function recordedWslMovedProject(ref: WslMoveProjectRef): WslMovedProject | null {
  const kind = 'repoId' in ref ? 'repo' : 'folder'
  const id = 'repoId' in ref ? ref.repoId : ref.folderWorkspaceId
  const project = known.find((entry) => entry.kind === kind && entry.id === id)
  return project && (!isWslMoveFenceReadable() || wslMoveHostDistro(ref) !== null) ? project : null
}

/** A moved repo whose local session state no cleanup may treat as a deregistered project's. */
export function isRecordedWslMovedRepo(repoId: string): boolean {
  return recordedWslMovedProject({ repoId }) !== null
}

/** Whether a repo's state must outlive its row: recorded or journaled moved, or unprovable. */
export function mayBeWslMovedRepo(repoId: string): boolean {
  return !canProveRepoIdsNotWslMoved() || isHostOwnedWslMovedRepo(repoId)
}

/** A repo the record or the journal names as moved, its local row retained or not. */
export function isHostOwnedWslMovedRepo(repoId: string): boolean {
  return isRecordedWslMovedRepo(repoId) || wslMoveHostDistro({ repoId }) !== null
}

/** A moved folder; its chats stay keyed `folder:<id>` under the same id. */
export function isRecordedWslMovedFolder(folderWorkspaceId: string): boolean {
  return recordedWslMovedProject({ folderWorkspaceId }) !== null
}

/**
 * Whether removing folder `row` must leave its session state alone: a moving or moved folder's
 * chats outlive its row and the host owns its live copy. A readable journal names every such
 * folder; without it the record may lag, so any local folder whose path could be in WSL counts.
 */
export function keepsWslMovedFolderSessions(
  row: (HostedRow & { folderPath: string }) | undefined
): boolean {
  if (!row) {
    return false
  }
  const ref = { folderWorkspaceId: row.id }
  if (isWslMoveFenceReadable()) {
    return (
      isLocalWslMoveRow(row) &&
      (isWslMoveProjectSessionFrozen(ref) || wslMoveHostDistro(ref) !== null)
    )
  }
  return (
    isRecordedWslMovedFolder(row.id) ||
    (isLocalWslMoveRow(row) && mayBeInWslWithoutLookup(row.folderPath))
  )
}

export function addRecordedWslMovedRepoIds(ids: Set<string>): void {
  for (const project of known) {
    if (project.kind === 'repo' && isRecordedWslMovedRepo(project.id)) {
      ids.add(project.id)
    }
  }
}

/**
 * The recorded moved project `ref` names once its retained local row is gone; null while that row
 * exists, so every reader keeps resolving through the row exactly as before.
 */
export function rowlessWslMovedProject(
  store: WslMovedChatRowStore | null | undefined,
  ref: WslMoveProjectRef | null
): WslMovedProject | null {
  const project = ref ? recordedWslMovedProject(ref) : null
  if (!project) {
    return null
  }
  const rows =
    project.kind === 'repo' ? (store?.getRepos() ?? []) : (store?.getFolderWorkspaces?.() ?? [])
  return rows.some((row) => row.id === project.id && isLocalWslMoveRow(row)) ? null : project
}

/**
 * `rowlessWslMovedProject` for a workspace key or worktree id, as session readers hold them. A
 * worktree must sit at a path this computer reached the project by (UNC on the recorded distro, or
 * a drive the move mapped to it):
 * the host's own workspaces share the repo id but carry its Linux paths.
 */
export function rowlessWslMovedProjectForWorkspace(
  store: WslMovedChatRowStore | null | undefined,
  workspaceId: string
): WslMovedProject | null {
  const project = rowlessWslMovedProject(store, wslMoveProjectRefForWorkspace(workspaceId))
  if (!project || project.kind === 'folder') {
    return project
  }
  const worktreePath = splitWorktreeIdForFilesystem(workspaceId)?.worktreePath
  const distro = worktreePath
    ? parseWslUncPath(
        toWslDistroUncPath(
          worktreePath,
          readableWslMoveFence()?.hostMappedDrives.get(project.id) ?? []
        )
      )?.distro
    : undefined
  return distro?.toLowerCase() === project.distro.toLowerCase() ? project : null
}

/** `moved` with the drive letters each move was journaled with, which this computer's paths may use. */
export function withWslMovedMappedDrives(moved: readonly WslMovedProject[]): WslMovedProject[] {
  return moved.map((project) => {
    const mappedDrives = readableWslMoveFence()?.hostMappedDrives.get(project.id) ?? []
    return mappedDrives.length > 0 ? { ...project, mappedDrives } : project
  })
}

/** A moved chat's old folder (or `folder`, its pinned one) as opened, and on the share its letter named then. */
export function wslMovedChatSource(
  workspaceId: string,
  folder?: string
): { path: string | null; sharePath: string | null; drives: readonly WslMappedDrive[] } | null {
  const ref = wslMoveProjectRefForWorkspace(workspaceId)
  const project = ref ? recordedWslMovedProject(ref) : null
  if (!ref || !(project || wslMoveHostDistro(ref))) {
    return null
  }
  const id = 'repoId' in ref ? ref.repoId : ref.folderWorkspaceId
  const path =
    folder ??
    ('repoId' in ref
      ? (splitWorktreeIdForFilesystem(workspaceId)?.worktreePath ?? null)
      : (project?.path ?? null))
  const drives = readableWslMoveFence()?.hostMappedDrives.get(id) ?? []
  return { path, sharePath: path && toWslDistroUncPath(path, drives), drives }
}

/**
 * Where file checkpoints of a chat running in `folder` are taken and restored. A moved chat's use
 * the share its drive letter named at the move, which no remap can redirect; null when unknown.
 */
export function wslMovedChatCheckpointFolder(
  { executionHostId, workspaceId }: { executionHostId: string; workspaceId: string },
  folder: string
): string | null {
  const source =
    executionHostId === LOCAL_EXECUTION_HOST_ID ? wslMovedChatSource(workspaceId, folder) : null
  if (!source?.sharePath) {
    return folder
  }
  const unknowable = !isWslMoveFenceReadable() && wslMappedDriveLetterForCheck(folder) !== null
  return unknowable ? null : source.sharePath
}

/** Whether `path`'s drive letter, now mapped to `share`, still names the folder at `sharePath`. */
export function driveStillLeadsTo(path: string, sharePath: string, share: string | null): boolean {
  const now = share
    ? parseWslUncPath(toWslDistroUncPath(path, [{ letter: path[0].toUpperCase(), share }]))
    : null
  const then = parseWslUncPath(sharePath)
  return (
    now !== null &&
    then !== null &&
    now.distro.toLowerCase() === then.distro.toLowerCase() &&
    now.linuxPath === then.linuxPath
  )
}

/**
 * The live repo ids a headless rebuild keeps: the store's rows plus recorded moved repos without
 * one. Null (keep every repo) when there is no store or the record can't prove which repos moved.
 */
export function liveRepoIdsWithRowlessWslMoved(
  store: WslMovedChatRowStore | null | undefined
): Set<string> | null {
  const repos = store?.getRepos?.()
  if (!repos || !canProveRepoIdsNotWslMoved()) {
    return null
  }
  const ids = new Set(repos.map((repo) => repo.id))
  for (const project of known) {
    if (project.kind === 'repo' && rowlessWslMovedProject(store, { repoId: project.id })) {
      ids.add(project.id)
    }
  }
  return ids
}
