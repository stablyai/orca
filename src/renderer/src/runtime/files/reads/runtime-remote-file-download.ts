import type { RuntimeFileReadChunkResult } from '../../../../../shared/file-content/runtime-file-read'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'
import type { RuntimeFileDownloadResult } from '../runtime-file-client-types'
import type { getRemoteFileArgs } from '../runtime-file-routing'
import type { TerminalArtifactGrantTarget } from '../grants/runtime-terminal-artifact-grant'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import { captureRuntimeEnvironmentRequestRevision } from '../../rpc/environment-revisions/runtime-environment-revision'
import { translate } from '@/i18n/i18n'
import { showDownloadProgressToast } from '@/lib/files/download/download-progress-toast'

const REMOTE_DOWNLOAD_CHUNK_BYTES = 384 * 1024

/** Carries no message, so callers show their own "Failed to download" toast. */
class RemoteFileChangedError extends Error {}

type RemoteFileVersion = Pick<
  RuntimeFileReadChunkResult,
  'size' | 'mtime' | 'ctime' | 'fileIdentity'
>

/** Identity counts only after growth: some network mounts renumber a file that did not change. */
function remoteFileWasReplaced(previous: RemoteFileVersion, current: RemoteFileVersion): boolean {
  if (previous.size === undefined || current.size === undefined) {
    return false
  }
  return current.size === previous.size
    ? current.mtime !== previous.mtime || current.ctime !== previous.ctime
    : current.size < previous.size || current.fileIdentity !== previous.fileIdentity
}

function remoteDownloadUpdateRequiredMessage(): string {
  return translate(
    'auto.runtime.errors.remoteDownloadUpdateRequired',
    'Remote file download requires a newer Orca server. Update the headless server and try again.'
  )
}

export type RemoteFileDownloadArgs = NonNullable<ReturnType<typeof getRemoteFileArgs>>

export async function remoteChunkedDownloadAvailable(
  remoteArgs: RemoteFileDownloadArgs
): Promise<boolean> {
  try {
    await callRuntimeRpc(
      remoteArgs.target,
      'files.readChunk',
      {
        worktree: remoteArgs.worktreeSelector,
        relativePath: remoteArgs.relativePath,
        offset: 0,
        length: 1
      },
      { timeoutMs: 60_000 }
    )
    return true
  } catch (error) {
    // Older hosts may lack chunk downloads but still satisfy preview-sized reads.
    if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
      return false
    }
    throw error
  }
}

export async function readRemoteDownloadChunk(
  remoteArgs: RemoteFileDownloadArgs,
  offset: number,
  expectedEnvironmentPairingRevision?: ReturnType<typeof captureRuntimeEnvironmentRequestRevision>
): Promise<RuntimeFileReadChunkResult> {
  return callRuntimeRpc(
    remoteArgs.target,
    'files.readChunk',
    {
      worktree: remoteArgs.worktreeSelector,
      relativePath: remoteArgs.relativePath,
      offset,
      length: REMOTE_DOWNLOAD_CHUNK_BYTES
    },
    { timeoutMs: 60_000, expectedEnvironmentPairingRevision }
  )
}

/** A workspace file on a paired host, streamed in pages, or in one reply from hosts that can't page. */
export async function downloadRemoteRuntimeFile(
  remoteArgs: RemoteFileDownloadArgs,
  suggestedName: string
): Promise<RuntimeFileDownloadResult> {
  if (!(await remoteChunkedDownloadAvailable(remoteArgs))) {
    return downloadRemoteFileViaPreview(remoteArgs, suggestedName)
  }
  // Why: every chunk must come from the pairing that was current when the download started.
  const expectedEnvironmentPairingRevision = captureRuntimeEnvironmentRequestRevision(
    remoteArgs.target.environmentId
  )
  return streamDownloadedFile(
    suggestedName,
    (offset) => readRemoteDownloadChunk(remoteArgs, offset, expectedEnvironmentPairingRevision),
    () =>
      callRuntimeRpc(
        remoteArgs.target,
        'files.stat',
        { worktree: remoteArgs.worktreeSelector, relativePath: remoteArgs.relativePath },
        { timeoutMs: 15_000, expectedEnvironmentPairingRevision }
      ).then((stat) => stat.size)
  )
}

/** A host file outside every workspace, paged through the grant the host issued for it. */
export function downloadGrantedRuntimeFile(
  grant: TerminalArtifactGrantTarget & { grantId: string },
  suggestedName: string
): Promise<RuntimeFileDownloadResult> {
  // Why: a grant id names a file only on the pairing that minted it.
  const expectedEnvironmentPairingRevision = captureRuntimeEnvironmentRequestRevision(
    grant.target.environmentId,
    grant.expectedEnvironmentPairingRevision
  )
  const file = {
    worktree: toRuntimeWorktreeSelector(grant.worktreeId),
    grantId: grant.grantId,
    absolutePath: grant.absolutePath
  }
  return streamDownloadedFile(
    suggestedName,
    (offset) =>
      callRuntimeRpc(
        grant.target,
        'files.readTerminalArtifactChunk',
        { ...file, offset, length: REMOTE_DOWNLOAD_CHUNK_BYTES },
        { timeoutMs: 60_000, expectedEnvironmentPairingRevision }
      ),
    () =>
      callRuntimeRpc(grant.target, 'files.statTerminalArtifact', file, {
        timeoutMs: 15_000,
        expectedEnvironmentPairingRevision
      }).then((stat) => stat.size)
  )
}

/** Appends pages to a user-chosen local file until EOF, discarding it on any failure or cancel. */
export async function streamDownloadedFile(
  suggestedName: string,
  readChunk: (offset: number) => Promise<RuntimeFileReadChunkResult>,
  readSize?: () => Promise<number>
): Promise<RuntimeFileDownloadResult> {
  // Why: stat overlaps the save dialog; a failed stat only hides the total, never blocks the download.
  const totalBytes = readSize
    ? readSize().then(
        (size) => size,
        () => null
      )
    : Promise.resolve(null)
  const download = await window.api.fs.startDownloadedFile({ suggestedName })
  if (download.canceled) {
    return download
  }

  const progress = showDownloadProgressToast(suggestedName, totalBytes)
  let finished = false
  try {
    let offset = 0
    let previous: RemoteFileVersion | undefined
    for (;;) {
      progress.signal.throwIfAborted()
      const chunk = await readChunk(offset)
      // Each page can reopen the path. Keep only the metadata, never the previous page's payload.
      const { size, mtime, ctime, fileIdentity } = chunk
      const current = { size, mtime, ctime, fileIdentity }
      const end = offset + chunk.bytesRead
      if (
        (previous && remoteFileWasReplaced(previous, current)) ||
        (size !== undefined && (end > size || (chunk.eof && end !== size)))
      ) {
        throw new RemoteFileChangedError()
      }
      previous = current
      if (chunk.bytesRead > 0) {
        await window.api.fs.appendDownloadedFileChunk({
          transferId: download.transferId,
          contentBase64: chunk.contentBase64
        })
      }
      offset = end
      progress.update(offset)
      if (chunk.eof) {
        break
      }
      if (chunk.bytesRead <= 0) {
        throw new Error('Remote download stalled before reaching EOF')
      }
    }
    // Why: a cancel during the last append would otherwise still commit the file.
    progress.signal.throwIfAborted()
    // Why: once the file commits, Cancel can no longer discard it, so stop offering it.
    progress.close()
    const result = await window.api.fs.finishDownloadedFile({ transferId: download.transferId })
    finished = true
    return result
  } catch (error) {
    if (progress.signal.aborted) {
      return { canceled: true }
    }
    throw error
  } finally {
    progress.close()
    if (!finished) {
      await window.api.fs.cancelDownloadedFile({ transferId: download.transferId }).catch(() => {})
    }
  }
}

export async function downloadRemoteFileViaPreview(
  remoteArgs: RemoteFileDownloadArgs,
  suggestedName: string
): Promise<RuntimeFileDownloadResult> {
  try {
    const result = await callRuntimeRpc(
      remoteArgs.target,
      'files.readPreview',
      { worktree: remoteArgs.worktreeSelector, relativePath: remoteArgs.relativePath },
      { timeoutMs: 15_000 }
    )
    // Legacy empty metadata-free binary means unsupported; recognized zero-byte previews remain valid.
    if (result.isBinary && !result.content && !result.isImage && !result.mimeType) {
      throw new Error(remoteDownloadUpdateRequiredMessage())
    }
    return await window.api.fs.saveDownloadedFile({
      suggestedName,
      content: result.content,
      encoding: result.isBinary ? 'base64' : 'utf8'
    })
  } catch (error) {
    if (isUnsupportedRemotePreviewDownload(error)) {
      throw new Error(remoteDownloadUpdateRequiredMessage())
    }
    throw error
  }
}

function isUnsupportedRemotePreviewDownload(error: unknown): boolean {
  if (!(error instanceof RuntimeRpcCallError)) {
    return false
  }
  return (
    error.code === 'method_not_found' ||
    (error.code === 'runtime_error' &&
      (error.message === 'file_too_large' || error.message === 'binary_file'))
  )
}
