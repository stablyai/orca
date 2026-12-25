import { posix, win32 } from 'node:path'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import type {
  WorkspaceSpaceDirectoryScanResult,
  WorkspaceSpaceItem,
  WorkspaceSpaceScanStatus,
  WorkspaceSpaceWorktree
} from '../../../shared/workspace-disk-space/workspace-space-types'
import type { WorkspaceSpaceEntryScan } from '../../../shared/workspace-disk-space/workspace-space-directory-frame'
import { getWorktreeExecutionHostId } from '../../../shared/execution-host/execution-host'

export function basenameWorkspaceFilesystemPath(pathValue: string): string {
  return looksLikeWindowsPath(pathValue) ? win32.basename(pathValue) : posix.basename(pathValue)
}

export function joinWorkspaceFilesystemPath(parent: string, child: string): string {
  return looksLikeWindowsPath(parent) ? win32.join(parent, child) : posix.join(parent, child)
}

function looksLikeWindowsPath(pathValue: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(pathValue) || pathValue.startsWith('\\\\')
}

export function toWorkspaceSpaceItem(stats: WorkspaceSpaceEntryScan): WorkspaceSpaceItem {
  return { name: stats.name, path: stats.path, kind: stats.kind, sizeBytes: stats.sizeBytes }
}

function createBaseWorktreeRow(repo: Repo, worktree: Worktree, scannedAt: number) {
  return {
    worktreeId: worktree.id,
    repoId: repo.id,
    executionHostId: getWorktreeExecutionHostId(worktree, repo),
    repoDisplayName: repo.displayName,
    repoPath: repo.path,
    displayName: worktree.displayName ?? '',
    path: worktree.path,
    branch: worktree.branch,
    isMainWorktree: worktree.isMainWorktree,
    ...(isFolderRepo(repo) ? { isFolder: true } : {}),
    isRemote: Boolean(repo.connectionId),
    isSparse: worktree.isSparse === true,
    canDelete: !worktree.isMainWorktree && !worktree.locked,
    lastActivityAt: worktree.lastActivityAt,
    scannedAt
  }
}

export function createUnavailableWorkspaceSpaceRow(
  repo: Repo,
  worktree: Worktree,
  scannedAt: number,
  status: Exclude<WorkspaceSpaceScanStatus, 'ok'>,
  error: string
): WorkspaceSpaceWorktree {
  return {
    ...createBaseWorktreeRow(repo, worktree, scannedAt),
    status,
    error,
    sizeBytes: 0,
    reclaimableBytes: 0,
    skippedEntryCount: 0,
    topLevelItems: [],
    omittedTopLevelItemCount: 0,
    omittedTopLevelSizeBytes: 0
  }
}

export function createScannedWorkspaceSpaceRow(
  repo: Repo,
  worktree: Worktree,
  scannedAt: number,
  scan: WorkspaceSpaceDirectoryScanResult
): WorkspaceSpaceWorktree {
  const base = createBaseWorktreeRow(repo, worktree, scannedAt)
  return {
    ...base,
    status: 'ok',
    error: null,
    sizeBytes: scan.sizeBytes,
    reclaimableBytes: base.canDelete ? scan.sizeBytes : 0,
    skippedEntryCount: scan.skippedEntryCount,
    topLevelItems: scan.topLevelItems,
    omittedTopLevelItemCount: scan.omittedTopLevelItemCount,
    omittedTopLevelSizeBytes: scan.omittedTopLevelSizeBytes
  }
}
