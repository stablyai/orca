import { resolve } from 'node:path'
import { areRuntimePathsIdenticalForWorkspaceProof } from '../../../../shared/file-access/cross-platform-path'
import type {
  WorkspaceContainmentProof,
  WorkspaceContainmentStatus
} from '../../../../shared/rpc-contract/filesystem/files-params'
import { statWithoutArchiveLock } from '../../../filesystem/asar-transparent-fs'
import {
  getConnectionExecutionHostId,
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { isDescendantOrEqual } from '../../../filesystem/local-file-io/filesystem-path-containment'
import {
  hasPositiveRegularFileMetadata,
  isCanonicalFileOwnedByWorkspace,
  isUnrelatedWslWorkspaceRoot,
  type WorkspaceFileRoot
} from '../../../filesystem/local-file-io/workspace-file-proof'
import { windowsFsPath } from '../../../wsl/filesystem/wsl-unc-drive-fs-path'
import {
  resolveRegisteredWorktreePath,
  getRegisteredWorktreeRootPaths
} from '../../worktrees/removal/registered-worktree-roots-cache'
import { parseWorktreeId } from '../../worktrees/paths/worktree-logic'
import { resolveDesktopAuthorizedPath } from '../access/local-file-access-resolution'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'

export type WorkspaceRootSnapshotForStat = {
  rootPath: string
  workspaceId: string
  executionHostId: ExecutionHostId
  folderWorkspaceId?: string
  repoId?: string
}

/** Captures the selected workspace identity and stored root without touching that root. */
export function captureWorkspaceRootForStat(
  workspaceId: string,
  store: FilesystemHandlerContext['store']
): WorkspaceRootSnapshotForStat | null {
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    const workspace = store.getFolderWorkspace(scope.folderWorkspaceId)
    if (!workspace) {
      return null
    }
    const group = store
      .getProjectGroups()
      .find((candidate) => candidate.id === workspace.projectGroupId)
    const hostId =
      workspace.executionHostId ??
      group?.executionHostId ??
      getConnectionExecutionHostId(workspace.connectionId ?? group?.connectionId)
    if (
      hostId !== LOCAL_EXECUTION_HOST_ID ||
      Boolean(workspace.connectionId?.trim() || group?.connectionId?.trim())
    ) {
      return null
    }
    return {
      rootPath: workspace.folderPath,
      workspaceId: folderWorkspaceKey(workspace.id),
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      folderWorkspaceId: workspace.id
    }
  }

  const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : workspaceId
  try {
    const { repoId, worktreePath } = parseWorktreeId(worktreeId)
    const repo = store.getRepo(repoId)
    const worktreeHostId = store.getWorktreeMeta(worktreeId)?.hostId
    if (
      !repo ||
      !isRepoOnCatalogHost(repo) ||
      (worktreeHostId !== undefined && worktreeHostId !== LOCAL_EXECUTION_HOST_ID)
    ) {
      return null
    }
    return {
      rootPath: worktreePath,
      workspaceId: worktreeId,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      repoId
    }
  } catch {
    return null
  }
}

async function resolveWorkspaceRootForStat(
  snapshot: WorkspaceRootSnapshotForStat,
  store: FilesystemHandlerContext['store']
): Promise<WorkspaceRootSnapshotForStat | null> {
  if (snapshot.folderWorkspaceId) {
    return {
      ...snapshot,
      rootPath: await resolveDesktopAuthorizedPath(snapshot.rootPath, store)
    }
  }
  if (!snapshot.repoId) {
    return null
  }
  try {
    const registeredPath = await resolveRegisteredWorktreePath(snapshot.rootPath, store)
    if (
      !isDescendantOrEqual(resolve(registeredPath), resolve(snapshot.rootPath)) ||
      !isDescendantOrEqual(resolve(snapshot.rootPath), resolve(registeredPath))
    ) {
      return null
    }
    const owner = (await getRegisteredWorktreeRootPaths(store)).some(
      (candidate) => candidate.workspaceId === snapshot.workspaceId
    )
    return owner ? { ...snapshot, rootPath: registeredPath } : null
  } catch {
    return null
  }
}

export function isWorkspaceProofBoundToSnapshot(
  snapshot: WorkspaceRootSnapshotForStat | null,
  workspaceProof: WorkspaceContainmentProof,
  capturedFilePath: string
): boolean {
  return Boolean(
    snapshot &&
    workspaceProof.workspaceId === snapshot.workspaceId &&
    workspaceProof.executionHostId === snapshot.executionHostId &&
    workspaceProof.expectedRootPath !== undefined &&
    workspaceProof.expectedFilePath !== undefined &&
    areRuntimePathsIdenticalForWorkspaceProof(workspaceProof.expectedRootPath, snapshot.rootPath) &&
    areRuntimePathsIdenticalForWorkspaceProof(workspaceProof.expectedFilePath, capturedFilePath)
  )
}

export function isWorkspaceRootSnapshotCurrent(
  snapshot: WorkspaceRootSnapshotForStat,
  workspaceId: string,
  store: FilesystemHandlerContext['store']
): boolean {
  const current = captureWorkspaceRootForStat(workspaceId, store)
  return Boolean(
    current &&
    current.workspaceId === snapshot.workspaceId &&
    current.executionHostId === snapshot.executionHostId &&
    areRuntimePathsIdenticalForWorkspaceProof(current.rootPath, snapshot.rootPath)
  )
}

export async function isPathInsideExactWorkspace(
  filePath: string,
  workspaceId: string,
  isDirectory: boolean,
  isFile: boolean,
  store: FilesystemHandlerContext['store'],
  workspaceProof?: WorkspaceContainmentProof,
  capturedFilePath = filePath,
  workspaceSnapshot?: WorkspaceRootSnapshotForStat | null
): Promise<{
  isInsideWorkspace: boolean
  workspaceProofStatus?: WorkspaceContainmentStatus
}> {
  const snapshot =
    workspaceSnapshot === undefined
      ? captureWorkspaceRootForStat(workspaceId, store)
      : workspaceSnapshot
  if (
    workspaceProof &&
    !isWorkspaceProofBoundToSnapshot(snapshot, workspaceProof, capturedFilePath)
  ) {
    return { isInsideWorkspace: false, workspaceProofStatus: 'stale' }
  }
  if (snapshot && !isWorkspaceRootSnapshotCurrent(snapshot, workspaceId, store)) {
    return {
      isInsideWorkspace: false,
      ...(workspaceProof ? { workspaceProofStatus: 'stale' as const } : {})
    }
  }
  const workspace = snapshot ? await resolveWorkspaceRootForStat(snapshot, store) : null
  if (
    workspaceProof &&
    (!snapshot ||
      !workspace ||
      !isWorkspaceRootSnapshotCurrent(snapshot, workspaceId, store) ||
      workspaceProof.workspaceId !== workspace.workspaceId ||
      workspaceProof.executionHostId !== workspace.executionHostId ||
      workspaceProof.expectedRootPath === undefined ||
      workspaceProof.expectedFilePath === undefined ||
      !areRuntimePathsIdenticalForWorkspaceProof(
        workspaceProof.expectedRootPath,
        workspace.rootPath
      ) ||
      !areRuntimePathsIdenticalForWorkspaceProof(workspaceProof.expectedFilePath, capturedFilePath))
  ) {
    return { isInsideWorkspace: false, workspaceProofStatus: 'stale' }
  }
  if (!workspace || !hasPositiveRegularFileMetadata({ isDirectory, isFile })) {
    return {
      isInsideWorkspace: false,
      ...(workspaceProof ? { workspaceProofStatus: 'verified' as const } : {})
    }
  }

  if (snapshot && !isWorkspaceRootSnapshotCurrent(snapshot, workspaceId, store)) {
    return {
      isInsideWorkspace: false,
      ...(workspaceProof ? { workspaceProofStatus: 'stale' as const } : {})
    }
  }

  const otherWorkspaceRoots: WorkspaceFileRoot[] = []
  for (const other of store.getFolderWorkspaces()) {
    if (other.id === workspace.folderWorkspaceId) {
      continue
    }
    const group = store
      .getProjectGroups()
      .find((candidate) => candidate.id === other.projectGroupId)
    const hostId =
      other.executionHostId ??
      group?.executionHostId ??
      getConnectionExecutionHostId(other.connectionId ?? group?.connectionId)
    if (
      hostId !== LOCAL_EXECUTION_HOST_ID ||
      Boolean(other.connectionId?.trim() || group?.connectionId?.trim())
    ) {
      continue
    }
    if (isUnrelatedWslWorkspaceRoot(other.folderPath, workspace.rootPath, filePath)) {
      continue
    }
    const otherRoot = await resolveDesktopAuthorizedPath(other.folderPath, store).catch(() => null)
    if (otherRoot) {
      otherWorkspaceRoots.push({
        workspaceId: folderWorkspaceKey(other.id),
        executionHostId: hostId,
        rootPath: otherRoot
      })
    }
  }
  for (const other of await getRegisteredWorktreeRootPaths(store)) {
    otherWorkspaceRoots.push(other)
  }
  try {
    if (!(await statWithoutArchiveLock(windowsFsPath(workspace.rootPath))).isDirectory()) {
      if (
        workspaceProof &&
        snapshot &&
        !isWorkspaceRootSnapshotCurrent(snapshot, workspaceId, store)
      ) {
        return { isInsideWorkspace: false, workspaceProofStatus: 'stale' }
      }
      return {
        isInsideWorkspace: false,
        ...(workspaceProof ? { workspaceProofStatus: 'verified' as const } : {})
      }
    }
  } catch {
    if (
      workspaceProof &&
      snapshot &&
      !isWorkspaceRootSnapshotCurrent(snapshot, workspaceId, store)
    ) {
      return { isInsideWorkspace: false, workspaceProofStatus: 'stale' }
    }
    return {
      isInsideWorkspace: false,
      ...(workspaceProof ? { workspaceProofStatus: 'verified' as const } : {})
    }
  }
  const isInsideWorkspace = await isCanonicalFileOwnedByWorkspace(
    filePath,
    workspace,
    otherWorkspaceRoots
  )
  if (snapshot && !isWorkspaceRootSnapshotCurrent(snapshot, workspaceId, store)) {
    return {
      isInsideWorkspace: false,
      ...(workspaceProof ? { workspaceProofStatus: 'stale' as const } : {})
    }
  }
  return {
    isInsideWorkspace,
    ...(workspaceProof ? { workspaceProofStatus: 'verified' as const } : {})
  }
}
