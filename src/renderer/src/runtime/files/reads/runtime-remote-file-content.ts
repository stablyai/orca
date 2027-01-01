import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RuntimeFileReadResult } from '../../../../../shared/file-content/runtime-file-read'
import { BINARY_PROBE_BYTES } from '../../../../../shared/file-preview/binary-buffer'
import { remoteFileRequest } from '../../../../../shared/file-access/remote-file-locator'
import type { RuntimeReadableFileContent } from '../runtime-file-client-types'
import type { RuntimeRemoteFileAddress } from './runtime-file-range-client'
import { readRemoteRangePreview } from './runtime-file-range-preview'
import {
  REMOTE_FILE_PAGED_READ_UNSUPPORTED_MESSAGE,
  pagedTextFileResult,
  pinRemoteFileAddress,
  readFileInChunks,
  readRemoteBinaryFile,
  readRemoteFileInChunks,
  remoteFileTooLargeError
} from './runtime-paged-file-read'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'

function isRpcRefusal(error: unknown, message: string): boolean {
  return error instanceof RuntimeRpcCallError && error.message === message
}

/** A paired runtime's file for the editor: streamed to a viewer by URL, previewed, or paged past one reply. */
export async function readRemoteFileContent(
  address: RuntimeRemoteFileAddress,
  opts: { pageOversizedBinary: boolean; expectedEnvironmentRuntimeId?: string }
): Promise<RuntimeReadableFileContent> {
  const { pageOversizedBinary, expectedEnvironmentRuntimeId } = opts
  const pinned = expectedEnvironmentRuntimeId !== undefined
  const remote = pinRemoteFileAddress(address)
  // Baseline checks discard binary content, so only readers that render bytes mint a stream.
  const rangePreview = pageOversizedBinary && !pinned ? await readRemoteRangePreview(remote) : null
  if (rangePreview) {
    return rangePreview
  }
  const rpcPin = {
    expectedEnvironmentPairingRevision: remote.expectedEnvironmentPairingRevision,
    ...(pinned ? { expectedEnvironmentRuntimeId } : {})
  }
  const { method, params } = remoteFileRequest(remote.worktree, remote, 'read')
  let result: RuntimeFileReadResult | null
  try {
    result = await callRuntimeRpc<RpcResultByMethod[typeof method]>(remote.target, method, params, {
      timeoutMs: 15_000,
      ...rpcPin
    })
  } catch (err) {
    // Typed binary_file refusal permits base64 preview for PDFs/images; unrelated errors cannot spoof this fallback.
    if (isRpcRefusal(err, 'binary_file')) {
      // Why: baseline checks call this too and discard binary content, so paging is opt-in.
      return pinned
        ? { content: '', isBinary: true }
        : readRemoteBinaryFile(remote, { pageOversized: pageOversizedBinary })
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
  if (!result || result.truncated) {
    // Replies stop at 512KiB; page the whole file or later editable saves truncate it.
    const chunkRpc = <Op extends 'stat' | 'readChunk'>(op: Op, ms: number, extra?: object) => {
      const r = remoteFileRequest(remote.worktree, remote, op)
      const p = extra ? { ...r.params, ...extra } : r.params
      return callRuntimeRpc<RpcResultByMethod[typeof r.method]>(remote.target, r.method, p, {
        timeoutMs: ms,
        ...rpcPin
      })
    }
    const paged = pinned
      ? await readFileInChunks({
          stat: () => chunkRpc('stat', 15_000),
          readChunk: (offset, length) => chunkRpc('readChunk', 60_000, { offset, length })
        })
      : await readRemoteFileInChunks(remote)
    if (paged.kind === 'ok') {
      return pagedTextFileResult(paged.bytes)
    }
    throw paged.kind === 'unsupported'
      ? new Error(REMOTE_FILE_PAGED_READ_UNSUPPORTED_MESSAGE)
      : remoteFileTooLargeError(paged.size)
  }
  return { content: result.content, isBinary: false }
}
