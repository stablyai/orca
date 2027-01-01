import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { RuntimeFileReadChunkResult } from '#shared/file-content/runtime-file-read'
import { showDownloadProgressToast } from '@/components/file-actions/download-progress-toast'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import type { RuntimeFileDownloadResult } from '../runtime-file-client-types'
import type { getRemoteFileArgs } from '../runtime-file-routing'
import type { TerminalArtifactGrantTarget } from '../grants/runtime-terminal-artifact-grant'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import { captureRuntimeEnvironmentRequestRevision } from '../../rpc/environment-revisions/runtime-environment-revision'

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

type RemoteFileDownloadArgs = NonNullable<ReturnType<typeof getRemoteFileArgs>>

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

/** A workspace file on a paired host, streamed in pages. */
export async function downloadRemoteRuntimeFile(
  remoteArgs: RemoteFileDownloadArgs,
  suggestedName: string
): Promise<RuntimeFileDownloadResult> {
  // Before the save dialog: a file that can't be read says so first, and the click can still wake a sleeping host.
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
  // Why: every chunk must come from the pairing that was current when the download started.
  const expectedEnvironmentPairingRevision = captureRuntimeEnvironmentRequestRevision(
    remoteArgs.target.environmentId
  )
  return streamDownloadedFile(
    suggestedName,
    (offset) => readRemoteDownloadChunk(remoteArgs, offset, expectedEnvironmentPairingRevision),
    callRuntimeRpc(
      remoteArgs.target,
      'files.stat',
      { worktree: remoteArgs.worktreeSelector, relativePath: remoteArgs.relativePath },
      { timeoutMs: 15_000, expectedEnvironmentPairingRevision }
    )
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
    callRuntimeRpc(grant.target, 'files.statTerminalArtifact', file, {
      timeoutMs: 15_000,
      expectedEnvironmentPairingRevision
    })
  )
}

/** Appends pages to a user-chosen local file until EOF, discarding it on any failure or cancel. */
export async function streamDownloadedFile(
  suggestedName: string,
  readChunk: (offset: number) => Promise<RuntimeFileReadChunkResult>,
  stat?: Promise<{ size: number }>
): Promise<RuntimeFileDownloadResult> {
  // Why: a failed stat only hides the total; it must never fail the download.
  const totalBytes = Promise.resolve(stat).then(
    (result) => result?.size ?? null,
    () => null
  )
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
      // Why: a signal on the RPC itself would open a new socket for every chunk.
      const chunk = await waitForPromiseWithSignal(readChunk(offset), progress.signal)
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
      // Why: checked after every write, so a cancel during the last one never saves the file.
      progress.signal.throwIfAborted()
      offset = end
      progress.update(offset)
      if (chunk.eof) {
        break
      }
      if (chunk.bytesRead <= 0) {
        throw new Error('Remote download stalled before reaching EOF')
      }
    }
    // Why: once the file is saved, Cancel can no longer discard it.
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
