import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { joinPath } from '@/lib/path'
import { normalizeRelativePath } from '#shared/file-access/cross-platform-path'
import {
  RUNTIME_UPLOAD_CANCELED_MESSAGE,
  type RuntimeUploadFileStreamRequest,
  type StagedRuntimeUploadFileIdentity
} from '#shared/file-import/runtime-upload-staging-contract'
import { isAbortSignalReason } from '#shared/concurrency/abort-signal-reason'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import {
  DROP_STAGING_GITIGNORE_CONTENT,
  DROP_STAGING_RELATIVE_DIR
} from '#shared/file-import/drop-staging-ignore'
import type { RuntimeFileOperationArgs } from '../runtime-file-client-types'
import { readRuntimeHostContact } from '../../hosts/connections/runtime-host-contact-regained'
import {
  callRuntimeFileImportMutation,
  type RuntimeFileImportSession
} from '../mutations/runtime-file-mutation-rpc'
import { removeRuntimeTempFile } from '../mutations/runtime-temp-file-removal'
import {
  getRemoteFileArgs,
  joinRuntimeRelativePath,
  withSshMutationExpectation
} from '../runtime-file-routing'
import { runtimeSiblingTempPath } from '../runtime-sibling-temp-path'
import { runtimePathExists } from '../metadata/runtime-file-metadata-client'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'

/** Locates a staged file on the client so main can stream it without the renderer reading it. */
type RuntimeUploadSource = {
  sourceRootPath: string
  entryRelativePath: string
  /** What staging observed; main refuses the upload if the source no longer matches. */
  expected: StagedRuntimeUploadFileIdentity
}

/** Cancel and progress for one file; `onProgress` gets this file's bytes the runtime acknowledged. */
type RuntimeUploadTransfer = {
  signal: AbortSignal
  onProgress: (sentBytes: number) => void
}

/** Stream one staged file to a temp path, then commit it; the temp path never outlives the call. */
export async function uploadRuntimeFileWithoutClobber(
  session: RuntimeFileImportSession,
  worktreeId: string,
  relativePath: string,
  source: RuntimeUploadSource,
  expectedSshConnectionGeneration?: number,
  expectedSshTargetId?: string,
  expectedExecutionHostId?: 'local' | `ssh:${string}`,
  transfer?: RuntimeUploadTransfer
): Promise<void> {
  // Before the try: a file cancelled while it waited has no temp file to delete.
  transfer?.signal.throwIfAborted()
  const tempRelativePath = runtimeSiblingTempPath(relativePath, 'upload')
  const contactAtStart = readRuntimeHostContact(session.target.environmentId)
  let hostRemovedTemp = false
  let cancelledFile = false
  try {
    session.assertCurrent()
    // Main owns file/socket handles and streams slices; renderer never loads the whole body.
    try {
      await streamUploadThroughMain(transfer, {
        environmentId: session.target.environmentId,
        sourceRootPath: source.sourceRootPath,
        entryRelativePath: source.entryRelativePath,
        expected: source.expected,
        worktree: toRuntimeWorktreeSelector(worktreeId),
        relativePath: tempRelativePath,
        expectedSshTargetId,
        expectedSshConnectionGeneration,
        expectedExecutionHostId,
        expectedEnvironmentPairingRevision: session.expectedEnvironmentPairingRevision,
        expectedEnvironmentRuntimeId: session.expectedEnvironmentRuntimeId
      })
    } catch (error) {
      // Import results expose this text directly; remove Electron’s remote-method wrapper.
      const message = extractIpcErrorMessage(error, 'Upload failed')
      if (message === RUNTIME_UPLOAD_CANCELED_MESSAGE) {
        transfer?.signal.throwIfAborted()
      }
      throw new Error(message)
    }
    await callRuntimeFileImportMutation(
      session,
      'files.commitUpload',
      {
        worktree: toRuntimeWorktreeSelector(worktreeId),
        tempRelativePath,
        finalRelativePath: relativePath,
        expectedSshTargetId,
        expectedSshConnectionGeneration,
        expectedExecutionHostId
      },
      30_000,
      // The call can first wait on a status probe; a cancel during it must not still commit the file.
      { beforeSend: () => transfer?.signal.throwIfAborted() }
    )
    // The commit removes the temp file; older servers could fail to over SSH without saying so.
    hostRemovedTemp = !expectedSshTargetId
  } catch (error) {
    // A folder's rollback also removes its temp files, and reports its own failure.
    cancelledFile = !source.entryRelativePath && isAbortSignalReason(transfer?.signal, error)
    throw error
  } finally {
    const temp = {
      worktree: toRuntimeWorktreeSelector(worktreeId),
      relativePath: tempRelativePath,
      recursive: false,
      expectedSshTargetId,
      expectedSshConnectionGeneration,
      expectedExecutionHostId
    }
    if (!hostRemovedTemp) {
      await removeRuntimeTempFile(
        session,
        temp,
        contactAtStart,
        () =>
          callRuntimeFileImportMutation(session, 'files.delete', temp, 15_000, {
            background: true
          }),
        cancelledFile
      )
    }
  }
}

async function streamUploadThroughMain(
  transfer: RuntimeUploadTransfer | undefined,
  request: RuntimeUploadFileStreamRequest
): Promise<void> {
  if (!transfer) {
    await window.api.fs.uploadExternalFileToRuntime(request)
    return
  }
  const uploadId = createNonSecureContextUuid()
  const stopProgress = window.api.fs.onRuntimeUploadProgress((event) => {
    // Ids are per file, so a late event from an earlier file is never counted here.
    if (event.uploadId === uploadId) {
      transfer.onProgress(event.sentBytes)
    }
  })
  const cancel = (): void => {
    void window.api.fs.cancelRuntimeUpload({ uploadId }).catch(() => {})
  }
  transfer.signal.addEventListener('abort', cancel, { once: true })
  try {
    await window.api.fs.uploadExternalFileToRuntime({ ...request, uploadId })
    // No progress event is sent for the last slice.
    transfer.onProgress(request.expected.byteLength)
  } finally {
    transfer.signal.removeEventListener('abort', cancel)
    stopProgress()
  }
}

export async function ensureRuntimeDirectory(
  context: RuntimeFileOperationArgs,
  destinationDir: string,
  session: RuntimeFileImportSession
): Promise<void> {
  const destinationArgs = getRemoteFileArgs(context, destinationDir)
  if (!destinationArgs) {
    return
  }
  const parts = normalizeRelativePath(destinationArgs.relativePath, context.worktreePath)
    .split('/')
    .filter((part) => part.length > 0)
  let current = ''
  for (const part of parts) {
    current = joinRuntimeRelativePath(current, part, context.worktreePath)
    const absolutePath = joinPath(context.worktreePath ?? '', current)
    session.assertCurrent()
    if (
      await runtimePathExists(
        context,
        absolutePath,
        session.expectedEnvironmentPairingRevision
      ).finally(session.throwIfCancelled)
    ) {
      continue
    }
    await callRuntimeFileImportMutation(
      session,
      'files.createDir',
      withSshMutationExpectation(context, {
        worktree: destinationArgs.worktreeSelector,
        relativePath: current
      }),
      15_000,
      { beforeSend: session.throwIfCancelled }
    )
  }
}

/**
 * Keeps uploaded drops out of `git status`, so they never block a plain workspace delete
 * or get swept into `git add -A`. Best effort: a failure here must not fail the drop.
 */
export async function ensureRuntimeDropStagingIgnored(
  context: RuntimeFileOperationArgs,
  destinationDir: string,
  session: RuntimeFileImportSession
): Promise<void> {
  const destinationArgs = getRemoteFileArgs(context, destinationDir)
  const destination =
    destinationArgs && normalizeRelativePath(destinationArgs.relativePath, context.worktreePath)
  if (
    !destinationArgs ||
    (destination !== DROP_STAGING_RELATIVE_DIR &&
      !destination?.startsWith(`${DROP_STAGING_RELATIVE_DIR}/`))
  ) {
    return
  }
  const ignoreRelativePath = joinRuntimeRelativePath(
    DROP_STAGING_RELATIVE_DIR,
    '.gitignore',
    context.worktreePath
  )
  try {
    session.assertCurrent()
    // A user-edited ignore file is theirs to keep; a concurrent drop can only rewrite the same content.
    if (
      await runtimePathExists(
        context,
        joinPath(context.worktreePath ?? '', ignoreRelativePath),
        session.expectedEnvironmentPairingRevision
      ).finally(session.throwIfCancelled)
    ) {
      return
    }
    await callRuntimeFileImportMutation(
      session,
      'files.write',
      withSshMutationExpectation(context, {
        worktree: destinationArgs.worktreeSelector,
        relativePath: ignoreRelativePath,
        content: DROP_STAGING_GITIGNORE_CONTENT
      }),
      15_000,
      { beforeSend: session.throwIfCancelled }
    )
  } catch {
    // The caller re-checks the session right after, so a stale host still fails there.
  }
}
