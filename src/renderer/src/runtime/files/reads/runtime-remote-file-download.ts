import type {
  RuntimeFilePreviewResult,
  RuntimeFileReadChunkResult
} from '../../../../../shared/file-content/runtime-file-read'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'
import type { RuntimeFileDownloadResult } from '../runtime-file-client-types'
import type { getRemoteFileArgs } from '../runtime-file-routing'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import { captureRuntimeEnvironmentRequestRevision } from '../../rpc/environment-revisions/runtime-environment-revision'
import { translate } from '@/i18n/i18n'

const REMOTE_DOWNLOAD_CHUNK_BYTES = 384 * 1024
function remoteDownloadUpdateRequiredMessage(): string {
  return translate(
    'auto.runtime.errors.remoteDownloadUpdateRequired',
    'Remote file download requires a newer Orca server. Update the headless server and try again.'
  )
}

export type RemoteFileDownloadArgs = NonNullable<ReturnType<typeof getRemoteFileArgs>> & {
  /** Pins probe, pages and preview to one pairing, so a re-pair cannot switch hosts mid-download. */
  expectedEnvironmentPairingRevision?: number
}

export async function remoteChunkedDownloadAvailable(
  remoteArgs: RemoteFileDownloadArgs
): Promise<boolean> {
  try {
    await callRuntimeRpc<RuntimeFileReadChunkResult>(
      remoteArgs.target,
      'files.readChunk',
      {
        worktree: remoteArgs.worktreeSelector,
        relativePath: remoteArgs.relativePath,
        offset: 0,
        length: 1
      },
      {
        timeoutMs: 60_000,
        expectedEnvironmentPairingRevision: remoteArgs.expectedEnvironmentPairingRevision
      }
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
  return callRuntimeRpc<RuntimeFileReadChunkResult>(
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
  // Why captured before the first await: every page of one download must come from one host.
  const pinned = {
    ...remoteArgs,
    expectedEnvironmentPairingRevision: captureRuntimeEnvironmentRequestRevision(
      remoteArgs.target.environmentId,
      remoteArgs.expectedEnvironmentPairingRevision
    )
  }
  if (!(await remoteChunkedDownloadAvailable(pinned))) {
    return downloadRemoteFileViaPreview(pinned, suggestedName)
  }
  const { expectedEnvironmentPairingRevision } = pinned
  return streamDownloadedFile(suggestedName, (offset) =>
    readRemoteDownloadChunk(pinned, offset, expectedEnvironmentPairingRevision)
  )
}

/** A host file outside every workspace, paged through the grant the host issued for it. */
export function downloadGrantedRuntimeFile(
  grant: {
    target: RuntimeClientTarget & { kind: 'environment' }
    worktreeId: string
    absolutePath: string
    grantId: string
  },
  suggestedName: string
): Promise<RuntimeFileDownloadResult> {
  // Why: a grant id names a file only on the pairing that minted it.
  const expectedEnvironmentPairingRevision = captureRuntimeEnvironmentRequestRevision(
    grant.target.environmentId
  )
  return streamDownloadedFile(suggestedName, (offset) =>
    callRuntimeRpc<RuntimeFileReadChunkResult>(
      grant.target,
      'files.readTerminalArtifactChunk',
      {
        worktree: toRuntimeWorktreeSelector(grant.worktreeId),
        grantId: grant.grantId,
        absolutePath: grant.absolutePath,
        offset,
        length: REMOTE_DOWNLOAD_CHUNK_BYTES
      },
      { timeoutMs: 60_000, expectedEnvironmentPairingRevision }
    )
  )
}

/** Appends pages to a user-chosen local file until EOF, discarding it on any failure. */
export async function streamDownloadedFile(
  suggestedName: string,
  readChunk: (offset: number) => Promise<RuntimeFileReadChunkResult>
): Promise<RuntimeFileDownloadResult> {
  const download = await window.api.fs.startDownloadedFile({ suggestedName })
  if (download.canceled) {
    return download
  }

  let finished = false
  try {
    let offset = 0
    for (;;) {
      const chunk = await readChunk(offset)
      if (chunk.bytesRead > 0) {
        await window.api.fs.appendDownloadedFileChunk({
          transferId: download.transferId,
          contentBase64: chunk.contentBase64
        })
      }
      offset += chunk.bytesRead
      if (chunk.eof) {
        break
      }
      if (chunk.bytesRead <= 0) {
        throw new Error('Remote download stalled before reaching EOF')
      }
    }
    const result = await window.api.fs.finishDownloadedFile({ transferId: download.transferId })
    finished = true
    return result
  } finally {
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
    const result = await callRuntimeRpc<RuntimeFilePreviewResult>(
      remoteArgs.target,
      'files.readPreview',
      { worktree: remoteArgs.worktreeSelector, relativePath: remoteArgs.relativePath },
      {
        timeoutMs: 15_000,
        expectedEnvironmentPairingRevision: remoteArgs.expectedEnvironmentPairingRevision
      }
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
