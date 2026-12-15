import { win32 } from 'node:path'
import type { LocalFileAccess } from '../../../../shared/file-access/local-file-access'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type {
  FilesystemStatResult,
  WorkspaceContainmentProof,
  WorkspaceContainmentStatus
} from '../../../../shared/rpc-contract/filesystem/files-params'
import { statWithoutArchiveLock } from '../../../filesystem/asar-transparent-fs'
import { SshHostNotServedError } from '../../../providers/ssh-host-not-served-error'
import { windowsFsPath } from '../../../wsl/filesystem/wsl-unc-drive-fs-path'
import { guardWslUncPathAccess } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { resolveLocalFileRequestPath } from '../access/local-file-access-resolution'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import {
  captureWorkspaceRootForStat,
  isPathInsideExactWorkspace,
  isWorkspaceProofBoundToSnapshot,
  isWorkspaceRootSnapshotCurrent,
  type WorkspaceRootSnapshotForStat
} from './workspace-file-metadata-proof'

type FilesystemStatArgs = {
  filePath: string
  connectionId?: string
  access?: LocalFileAccess
  workspaceId?: string
  workspaceProof?: WorkspaceContainmentProof
  wakeWslDistro?: boolean
}

async function withWorkspaceRootWslGuard<T>(
  workspace: WorkspaceRootSnapshotForStat,
  access: () => Promise<T>,
  wake: boolean
): Promise<T> {
  return guardWslUncPathAccess(windowsFsPath(workspace.rootPath), access, { wake })
}

function staleWorkspaceProofStatResult(): FilesystemStatResult {
  return {
    size: 0,
    isDirectory: false,
    isFile: false,
    isInsideWorkspace: false,
    workspaceProofStatus: 'stale',
    mtime: 0
  }
}

export function registerFilesystemStatHandler(
  context: FilesystemHandlerContext,
  ipc: IpcHandleRegistrar
): void {
  const { store } = context

  ipc.handle('fs:stat', async (_event, args: FilesystemStatArgs): Promise<FilesystemStatResult> => {
    if (args.connectionId) {
      throw new SshHostNotServedError(args.connectionId)
    }
    const workspaceSnapshot = args.workspaceId
      ? captureWorkspaceRootForStat(args.workspaceId, store)
      : null
    const workspaceProofBound =
      args.workspaceProof &&
      args.workspaceId &&
      isWorkspaceProofBoundToSnapshot(workspaceSnapshot, args.workspaceProof, args.filePath)
    const isCapturedWorkspaceProofCurrent = (): boolean =>
      Boolean(
        args.workspaceProof &&
        args.workspaceId &&
        workspaceSnapshot &&
        isWorkspaceRootSnapshotCurrent(workspaceSnapshot, args.workspaceId, store)
      )
    let preflightWorkspaceResult:
      | { isInsideWorkspace: boolean; workspaceProofStatus?: WorkspaceContainmentStatus }
      | undefined
    try {
      preflightWorkspaceResult = args.workspaceProof
        ? workspaceProofBound && workspaceSnapshot
          ? await withWorkspaceRootWslGuard(
              workspaceSnapshot,
              () =>
                isPathInsideExactWorkspace(
                  args.filePath,
                  args.workspaceId!,
                  false,
                  false,
                  store,
                  args.workspaceProof,
                  args.filePath,
                  workspaceSnapshot
                ),
              args.wakeWslDistro === true
            )
          : { isInsideWorkspace: false, workspaceProofStatus: 'stale' as const }
        : undefined
    } catch (error) {
      if (args.workspaceProof && !isCapturedWorkspaceProofCurrent()) {
        return staleWorkspaceProofStatResult()
      }
      throw error
    }
    if (preflightWorkspaceResult?.workspaceProofStatus === 'stale') {
      return staleWorkspaceProofStatResult()
    }
    if (args.workspaceProof && !isCapturedWorkspaceProofCurrent()) {
      return staleWorkspaceProofStatResult()
    }
    // Parent segments can move a WSL drvfs spelling outside /mnt before Windows path translation.
    const normalizedFilePath = isWslUncPath(args.filePath)
      ? win32.resolve(args.filePath)
      : args.filePath
    try {
      return await guardWslUncPathAccess(
        windowsFsPath(normalizedFilePath),
        async () => {
          if (args.workspaceProof && !isCapturedWorkspaceProofCurrent()) {
            return staleWorkspaceProofStatResult()
          }
          const filePath = await resolveLocalFileRequestPath(normalizedFilePath, args.access, store)
          if (args.workspaceProof && !isCapturedWorkspaceProofCurrent()) {
            return staleWorkspaceProofStatResult()
          }
          const stats = await statWithoutArchiveLock(windowsFsPath(filePath))
          const workspaceId = args.workspaceId
          const workspaceResult = workspaceId
            ? workspaceSnapshot
              ? await withWorkspaceRootWslGuard(
                  workspaceSnapshot,
                  () =>
                    isPathInsideExactWorkspace(
                      filePath,
                      workspaceId,
                      stats.isDirectory(),
                      stats.isFile(),
                      store,
                      args.workspaceProof,
                      args.filePath,
                      workspaceSnapshot
                    ),
                  args.wakeWslDistro === true
                )
              : args.workspaceProof
                ? { isInsideWorkspace: false, workspaceProofStatus: 'stale' as const }
                : { isInsideWorkspace: false }
            : args.workspaceProof
              ? { isInsideWorkspace: false, workspaceProofStatus: 'stale' as const }
              : undefined
          return {
            size: stats.size,
            isDirectory: stats.isDirectory(),
            isFile: stats.isFile(),
            ...(workspaceResult ? { isInsideWorkspace: workspaceResult.isInsideWorkspace } : {}),
            ...(workspaceResult?.workspaceProofStatus
              ? { workspaceProofStatus: workspaceResult.workspaceProofStatus }
              : {}),
            mtime: stats.mtimeMs
          }
        },
        { wake: args.wakeWslDistro === true }
      )
    } catch (error) {
      if (args.workspaceProof && !isCapturedWorkspaceProofCurrent()) {
        return staleWorkspaceProofStatResult()
      }
      throw error
    }
  })
}
