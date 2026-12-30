import { normalizeRelativePath } from '../../../../../shared/file-access/cross-platform-path'

import type { RuntimeFileOperationArgs } from '../runtime-file-client-types'
import {
  assertLocalFilesystemFallbackAllowed,
  canReadRelativeRuntimeFile,
  getRelativePathInsideWorktree,
  getRemoteFileArgs,
  withSshMutationExpectation,
  localAccess
} from '../runtime-file-routing'
import { isWslDeleteUnconfirmed } from '#shared/file-access/trash-delete-failure'
import { callRuntimeFileMutation } from './runtime-file-mutation-rpc'
import { isRuntimeFileWriteRefusal } from '../../rpc/calls/runtime-rpc-result'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import type { LocalFileAccess } from '../../../../../shared/file-access/local-file-access'
import { REMOTE_RUNTIME_MAX_FILE_WRITE_CONTENT_BYTES } from '../../../../../shared/remote-runtime/remote-runtime-memory-limits'
import { formatFileSize } from '../../../../../shared/text/format-bytes'
import {
  FILE_WRITE_OK,
  FileWriteRefusedError,
  parseFileWriteResult,
  type FileWriteDiskPrecondition,
  type FileWriteResult
} from '../../../../../shared/file-write/file-write-disk-precondition'
import { writeRemoteFileIfUnchanged } from './runtime-file-write-disk-precondition'
import { writeRemoteFileStaged } from './runtime-staged-file-save'

// Why: the host replies once the last file is gone or copied; a big folder takes minutes.
const DELETE_OR_COPY_TIMEOUT = { timeoutMs: 15_000, responseTimeoutMs: 5 * 60_000 }

/** Null when the content fits one request; otherwise the refusal an older host's frame cap needs. */
function remoteWriteTooLargeError(content: string): Error | null {
  // Why: one UTF-16 unit escapes to at most 6 bytes, so most saves skip encoding.
  if (content.length * 6 + 2 <= REMOTE_RUNTIME_MAX_FILE_WRITE_CONTENT_BYTES) {
    return null
  }
  const bytes = new TextEncoder().encode(JSON.stringify(content)).length
  // Why: size rounds up and limit down, so a refused size never reads at or below its limit.
  return bytes > REMOTE_RUNTIME_MAX_FILE_WRITE_CONTENT_BYTES
    ? new Error(
        `File is too large to save to a remote Orca server (${formatFileSize(bytes, 'up')}; the limit is ${formatFileSize(REMOTE_RUNTIME_MAX_FILE_WRITE_CONTENT_BYTES, 'down')}).`
      )
    : null
}

/** Refuses a save the host's frame cap would reject by dropping the whole connection. */
export function assertRemoteWriteFitsOneRequest(content: string): void {
  const tooLarge = remoteWriteTooLargeError(content)
  if (tooLarge) {
    throw tooLarge
  }
}

/** Runs before every write and may cancel it by throwing (e.g. a file Perforce left read-only). */
export type RuntimeFileWriteGuard = (
  context: RuntimeFileOperationArgs,
  filePath: string
) => Promise<void>

// Why: registered by the app instead of imported, because guards read '@/store', whose editor
// slices import this client. Unset (tests, headless), a write goes straight to disk.
let fileWriteGuard: RuntimeFileWriteGuard | null = null

export function setRuntimeFileWriteGuard(next: RuntimeFileWriteGuard | null): void {
  fileWriteGuard = next
}

/** With `diskPrecondition`, a write whose target no longer matches the baseline is refused, not written. */
export async function writeRuntimeFile(
  context: RuntimeFileOperationArgs,
  filePath: string,
  content: string,
  access?: LocalFileAccess,
  diskPrecondition?: FileWriteDiskPrecondition,
  /** Runs at the last moment before the bytes are sent; throwing aborts the write. */
  beforeSend?: (provenRuntimeId?: string) => void,
  options?: {
    /**
     * A staged save whose commit reply is lost reads the file back and counts as written when the
     * host holds the sent text. Not for a restore whose reversal deletes the file: matching text
     * is no proof that it wrote it.
     */
    recoverLostReply?: boolean
  }
): Promise<FileWriteResult> {
  const remoteArgs = getRemoteFileArgs(context, filePath)
  if (!remoteArgs) {
    assertLocalFilesystemFallbackAllowed(context)
    await fileWriteGuard?.(context, filePath)
    beforeSend?.()
    return parseFileWriteResult(
      await window.api.fs.writeFile(
        withSshMutationExpectation(context, {
          filePath,
          content,
          connectionId: context.connectionId,
          ...localAccess(context.connectionId, access),
          ...(diskPrecondition ? { diskPrecondition } : {})
        })
      )
    )
  }
  await fileWriteGuard?.(context, filePath)
  const remoteContext = { ...context, target: remoteArgs.target }
  const tooLarge = remoteWriteTooLargeError(content)
  if (tooLarge) {
    const location = withSshMutationExpectation(context, {
      worktree: remoteArgs.worktreeSelector,
      relativePath: remoteArgs.relativePath
    })
    return writeRemoteFileStaged(
      remoteContext,
      filePath,
      location,
      content,
      diskPrecondition,
      () => tooLarge,
      beforeSend,
      options?.recoverLostReply
    )
  }
  const params = withSshMutationExpectation(context, {
    worktree: remoteArgs.worktreeSelector,
    relativePath: remoteArgs.relativePath,
    content
  })
  if (!diskPrecondition) {
    await callRuntimeFileMutation(
      remoteArgs.target,
      'files.write',
      params,
      15_000,
      undefined,
      beforeSend,
      context.expectedEnvironmentRuntimeId
    )
    return FILE_WRITE_OK
  }
  return writeRemoteFileIfUnchanged(
    remoteContext,
    filePath,
    content,
    params,
    diskPrecondition,
    beforeSend
  )
}

export async function createRuntimePath(
  context: RuntimeFileOperationArgs,
  path: string,
  kind: 'file' | 'directory'
): Promise<void> {
  const remoteArgs = getRemoteFileArgs(context, path)
  if (!remoteArgs) {
    assertLocalFilesystemFallbackAllowed(context)
    await (kind === 'directory'
      ? window.api.fs.createDir(
          withSshMutationExpectation(context, { dirPath: path, connectionId: context.connectionId })
        )
      : window.api.fs.createFile(
          withSshMutationExpectation(context, {
            filePath: path,
            connectionId: context.connectionId
          })
        ))
    return
  }
  await callRuntimeFileMutation(
    remoteArgs.target,
    kind === 'directory' ? 'files.createDir' : 'files.createFile',
    withSshMutationExpectation(context, {
      worktree: remoteArgs.worktreeSelector,
      relativePath: remoteArgs.relativePath
    }),
    15_000
  )
}

export async function renameRuntimePath(
  context: RuntimeFileOperationArgs,
  oldPath: string,
  newPath: string,
  access?: LocalFileAccess
): Promise<void> {
  const oldRemoteArgs = getRemoteFileArgs(context, oldPath)
  const newRelativePath = getRelativePathInsideWorktree(context.worktreePath, newPath)
  if (!oldRemoteArgs || newRelativePath === null) {
    assertLocalFilesystemFallbackAllowed(context)
    const result = await window.api.fs.rename(
      withSshMutationExpectation(context, {
        oldPath,
        newPath,
        connectionId: context.connectionId,
        ...localAccess(context.connectionId, access)
      })
    )
    if (result?.ok === false) {
      throw new FileWriteRefusedError(result.message)
    }
    return
  }
  try {
    await callRuntimeFileMutation(
      oldRemoteArgs.target,
      'files.rename',
      withSshMutationExpectation(context, {
        worktree: oldRemoteArgs.worktreeSelector,
        oldRelativePath: oldRemoteArgs.relativePath,
        newRelativePath
      }),
      15_000
    )
  } catch (error) {
    throw isRuntimeFileWriteRefusal(error) ? new FileWriteRefusedError(error.message) : error
  }
}

export async function copyRuntimePath(
  context: RuntimeFileOperationArgs,
  sourcePath: string,
  destinationPath: string
): Promise<void> {
  const sourceArgs = getRemoteFileArgs(context, sourcePath)
  const destinationArgs = getRemoteFileArgs(context, destinationPath)
  if (!sourceArgs || !destinationArgs) {
    assertLocalFilesystemFallbackAllowed(context)
    await window.api.fs.copy(
      withSshMutationExpectation(context, {
        sourcePath,
        destinationPath,
        connectionId: context.connectionId
      })
    )
    return
  }
  await callRuntimeFileMutation(
    sourceArgs.target,
    'files.copy',
    withSshMutationExpectation(context, {
      worktree: sourceArgs.worktreeSelector,
      sourceRelativePath: sourceArgs.relativePath,
      destinationRelativePath: destinationArgs.relativePath
    }),
    DELETE_OR_COPY_TIMEOUT
  )
}

export async function deleteRuntimePath(
  context: RuntimeFileOperationArgs,
  targetPath: string,
  recursive?: boolean,
  options?: { permanent?: boolean }
): Promise<void> {
  const remoteArgs = getRemoteFileArgs(context, targetPath)
  if (!remoteArgs) {
    assertLocalFilesystemFallbackAllowed(context)
    await window.api.fs.deletePath(
      withSshMutationExpectation(context, {
        targetPath,
        connectionId: context.connectionId,
        recursive,
        ...(options?.permanent === true ? { permanent: true } : {})
      })
    )
    return
  }
  await callRuntimeFileMutation(
    remoteArgs.target,
    'files.delete',
    withSshMutationExpectation(context, {
      worktree: remoteArgs.worktreeSelector,
      relativePath: remoteArgs.relativePath,
      recursive
    }),
    recursive ? DELETE_OR_COPY_TIMEOUT : 15_000
  )
}

/** For an Undo the user asked for: to the Trash, or for good where WSL has none. */
export async function discardRuntimePath(
  context: RuntimeFileOperationArgs,
  targetPath: string,
  recursive?: boolean
): Promise<void> {
  try {
    await deleteRuntimePath(context, targetPath, recursive)
  } catch (error) {
    if (!isWslDeleteUnconfirmed(error)) {
      throw error
    }
    await deleteRuntimePath(context, targetPath, recursive, { permanent: true })
  }
}

export async function deleteRuntimeRelativePath(
  context: RuntimeFileOperationArgs,
  relativePath: string,
  recursive?: boolean
): Promise<boolean> {
  const target = context.target
  if (
    target.kind !== 'environment' ||
    !context.worktreeId ||
    !canReadRelativeRuntimeFile(relativePath)
  ) {
    return false
  }
  await callRuntimeFileMutation(
    target,
    'files.delete',
    withSshMutationExpectation(context, {
      worktree: toRuntimeWorktreeSelector(context.worktreeId),
      relativePath: normalizeRelativePath(relativePath, context.worktreePath),
      recursive
    }),
    recursive ? DELETE_OR_COPY_TIMEOUT : 15_000
  )
  return true
}
