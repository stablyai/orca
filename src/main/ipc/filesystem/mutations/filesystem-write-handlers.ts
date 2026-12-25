import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { lstat, writeFile } from 'node:fs/promises'
import { rm } from '../../../filesystem/asar-transparent-fs'
import type { SshMutationExpectation } from '../../../../shared/remote-runtime/ssh/ssh-types'
import { assertSshMutationExpectation } from '../../../ssh/connection/authority/ssh-connection-generation'
import { SshHostNotServedError } from '../../../providers/ssh-host-not-served-error'
import { tryDeleteWslUncPath } from '../../../wsl/filesystem/wsl-unc-delete'
import type { LocalFileAccess } from '../../../../shared/file-access/local-file-access'
import {
  resolveDesktopAuthorizedPath,
  resolveLocalWriteRequestPath
} from '../../../filesystem/access/local-file-access-resolution'
import { isENOENT } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { registerFilesystemMutationHandlers } from './filesystem-mutations'
import { registerAgentSessionAttachmentUploadHandlers } from '../../agent-attachments/agent-session-attachment-upload-ipc'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import type {
  FileWriteDiskPrecondition,
  FileWriteResult
} from '../../../../shared/file-write/file-write-disk-precondition'
import { writeLocalTextFileWithDiskPrecondition } from '../../../filesystem/local-file-io/local-disk-write-precondition'
import { replaceLocalFileBytesIfUnchanged } from '../../../filesystem/local-file-io/local-disk-bytes-replace'
import type { FileBytesWritePrecondition } from '../../../../shared/file-write/file-bytes-write'
import { wslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { windowsFsPath } from '../../../wsl/filesystem/wsl-unc-drive-fs-path'
import {
  TRASH_DELETE_FAILED_MESSAGE,
  WSL_DELETE_UNCONFIRMED_MESSAGE
} from '../../../../shared/file-access/trash-delete-failure'
import { errorMessage } from '../../../../shared/errors/error-message'

export function registerFilesystemWriteHandlers(
  context: FilesystemHandlerContext,
  ipc: IpcHandleRegistrar
): void {
  const { store } = context

  ipc.handle(
    'fs:writeFile',
    async (
      _event,
      args: {
        filePath: string
        content: string
        connectionId?: string
        access?: LocalFileAccess
        diskPrecondition?: FileWriteDiskPrecondition
      } & SshMutationExpectation
    ): Promise<FileWriteResult> => {
      assertSshMutationExpectation(
        args.connectionId,
        args.expectedSshTargetId,
        args.expectedSshConnectionGeneration,
        args.expectedExecutionHostId
      )
      if (args.connectionId) {
        throw new SshHostNotServedError(args.connectionId)
      }
      const filePath = await resolveLocalWriteRequestPath(args.filePath, args.access, store)
      try {
        const fileStats = await lstat(windowsFsPath(filePath))
        if (fileStats.isDirectory()) {
          throw new Error('Cannot write to a directory')
        }
      } catch (error) {
        if (!isENOENT(error)) {
          throw error
        }
      }
      let saved: ((saved: string) => void) | null | undefined
      const result = await writeLocalTextFileWithDiskPrecondition(
        filePath,
        args.content,
        args.diskPrecondition,
        async (path) => {
          saved = await context.beforeEditorSave?.(path)
        }
      )
      if (result.ok) {
        saved?.(args.content)
      }
      return result
    }
  )

  ipc.handle(
    'fs:writeFileBytes',
    async (
      _event,
      args: {
        filePath: string
        bytes: Uint8Array
        connectionId?: string
        access?: LocalFileAccess
        diskPrecondition: FileBytesWritePrecondition
      } & SshMutationExpectation
    ): Promise<FileWriteResult> => {
      assertSshMutationExpectation(
        args.connectionId,
        args.expectedSshTargetId,
        args.expectedSshConnectionGeneration,
        args.expectedExecutionHostId
      )
      if (args.connectionId) {
        throw new SshHostNotServedError(args.connectionId)
      }
      if (!(args.bytes instanceof Uint8Array)) {
        throw new Error('Missing file content')
      }
      const filePath = await resolveLocalWriteRequestPath(args.filePath, args.access, store)
      return replaceLocalFileBytesIfUnchanged(
        filePath,
        (tempPath, options) => writeFile(tempPath, args.bytes, options),
        args.diskPrecondition ?? {}
      )
    }
  )

  ipc.handle(
    'fs:deletePath',
    async (
      _event,
      args: {
        targetPath: string
        connectionId?: string
        recursive?: boolean
        permanent?: boolean
      } & SshMutationExpectation
    ): Promise<void> => {
      assertSshMutationExpectation(
        args.connectionId,
        args.expectedSshTargetId,
        args.expectedSshConnectionGeneration,
        args.expectedExecutionHostId
      )
      if (args.connectionId) {
        throw new SshHostNotServedError(args.connectionId)
      }
      const assertMayDelete = (path: string): void => {
        if (args.permanent !== true && wslDistroForPath(path)) {
          throw new Error(WSL_DELETE_UNCONFIRMED_MESSAGE)
        }
      }
      // Before the resolve, whose read would start a stopped distro.
      assertMayDelete(args.targetPath)
      // Delete the symlink entry, not a realpath target that may be outside allowed roots.
      const targetPath = await resolveDesktopAuthorizedPath(args.targetPath, store, {
        preserveSymlink: true
      })
      assertMayDelete(targetPath)
      // WSL UNC has no Recycle Bin; hard-delete inside the distro (#6415).
      if (await tryDeleteWslUncPath(targetPath, { recursive: args.recursive })) {
        return
      }
      if (args.permanent === true) {
        await rm(windowsFsPath(targetPath), { recursive: args.recursive === true, force: true })
        return
      }
      if (!context.trashItem) {
        throw new Error('Trash handler is not configured')
      }
      // Concurrent external deletion must leave UI deletion idempotent.
      try {
        await context.trashItem(targetPath)
      } catch (error) {
        if (isENOENT(error)) {
          return
        }
        // Tagged so the renderer can offer permanent deletion (e.g. drive with Recycle Bin disabled).
        const reason = errorMessage(error)
        throw new Error(`${TRASH_DELETE_FAILED_MESSAGE}: ${reason}`)
      }
    }
  )

  registerFilesystemMutationHandlers(store, ipc)
  registerAgentSessionAttachmentUploadHandlers(ipc)
}
