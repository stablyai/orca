import type { RuntimeFileReadResult } from '../../../../../shared/file-content/runtime-file-read'
import { decodeFileViewerText } from '../../../../../shared/file-content/file-viewer-text'
import { BINARY_PROBE_BYTES } from '../../../../../shared/file-preview/binary-buffer'
import { remoteFileRequest } from '../../../../../shared/file-access/remote-file-locator'
import type { RuntimeReadableFileContent } from '../runtime-file-client-types'
import type { RuntimeRemoteFileAddress } from './runtime-file-range-client'
import { readRemoteRangePreview } from './runtime-file-range-preview'
import {
  REMOTE_FILE_PAGED_READ_UNSUPPORTED_MESSAGE,
  pagedTextFileResult,
  pinRemoteFileAddress,
  readRemoteBinaryFile,
  readRemoteFileInChunks
} from './runtime-paged-file-read'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'

function isRpcRefusal(error: unknown, message: string): boolean {
  return error instanceof RuntimeRpcCallError && error.message === message
}

/** A paired runtime's file for the editor: streamed to a viewer by URL, previewed, or paged past one reply. */
export async function readRemoteFileContent(
  address: RuntimeRemoteFileAddress,
  { pageOversizedBinary }: { pageOversizedBinary: boolean }
): Promise<RuntimeReadableFileContent> {
  const remote = pinRemoteFileAddress(address)
  // Baseline checks discard binary content, so only readers that render bytes mint a stream.
  const rangePreview = pageOversizedBinary ? await readRemoteRangePreview(remote) : null
  if (rangePreview) {
    return rangePreview
  }
  const { method, params } = remoteFileRequest(remote.worktree, remote, 'read')
  let result: RuntimeFileReadResult | null
  try {
    result = await callRuntimeRpc<RuntimeFileReadResult>(remote.target, method, params, {
      timeoutMs: 15_000,
      expectedEnvironmentPairingRevision: remote.expectedEnvironmentPairingRevision
    })
  } catch (err) {
    // Typed binary_file refusal permits base64 preview for PDFs/images; unrelated errors cannot spoof this fallback.
    if (isRpcRefusal(err, 'binary_file')) {
      // Why: baseline checks call this too and discard binary content, so paging is opt-in.
      return readRemoteBinaryFile(remote, { pageOversized: pageOversizedBinary })
    }
    // Why: a granted file past one reply is refused whole rather than cut short.
    if (remote.grantId === undefined || !isRpcRefusal(err, 'file_too_large')) {
      throw err
    }
    result = null
  }
  // Hosts before content sniffing send an unlisted binary as text; NUL is git's binary signal.
  if (result?.content.slice(0, BINARY_PROBE_BYTES).includes('\0')) {
    return { content: '', isBinary: true }
  }
  // files.read returns UTF-8 text, even on older SSH hosts. Recover the original
  // bytes only for viewers, keeping disk comparisons on their UTF-8 baseline.
  const complete = result?.truncated ? null : result
  if (!complete || (pageOversizedBinary && complete.content.includes('\uFFFD'))) {
    // A literal U+FFFD is valid UTF-8. An optional byte read must not break a complete reply.
    const paged = await readRemoteFileInChunks(remote).catch((error) => {
      if (!complete) {
        throw error
      }
      return { kind: 'unsupported' } as const
    })
    if (paged.kind === 'ok') {
      if (pageOversizedBinary && !paged.bytes.subarray(0, BINARY_PROBE_BYTES).includes(0)) {
        return decodeFileViewerText(paged.bytes)
      }
      return pagedTextFileResult(paged.bytes)
    }
    if (complete) {
      return { content: complete.content, isBinary: false }
    }
    throw new Error(
      paged.kind === 'unsupported'
        ? REMOTE_FILE_PAGED_READ_UNSUPPORTED_MESSAGE
        : `Remote file is too large to open in the editor (${paged.size} bytes)`
    )
  }
  return { content: complete.content, isBinary: false }
}
