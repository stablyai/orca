// Stats a workspace/terminal-artifact file and exposes a range reader for progressive playback.

import {
  MEDIA_FILE_STREAM_FRAME_BYTES,
  sameMediaFileVersion
} from '../../../../src/shared/file-content/media-file-stream'
import { remoteFileRequest } from '../../../../src/shared/file-access/remote-file-locator'
import { translate } from '../../i18n/mobile-i18n'
import { isMobileMethodUnavailableError } from '../../transport/rpc/mobile-method-unavailable'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import {
  artifactParams,
  chunkRead,
  decodeChunkBase64,
  MOBILE_MEDIA_CHUNK_BYTES,
  MOBILE_MEDIA_MAX_BYTES,
  MobileMediaHostOutdatedError,
  MobileMediaTooLargeError,
  statMobileMediaTarget,
  terminalArtifactChunkRead,
  type MobileMediaDownloadOptions,
  type MobileMediaDownloadTarget
} from './mobile-file-media-download'
import { createStreamedChunkReader, type MobileMediaStreamClient } from './mobile-media-file-stream'

// Keep 2 concurrent range replies (~683 KiB) safely under the 1 MiB relay queue and desktop gzip soft cap.
const PROGRESSIVE_FILE_CHUNK_BYTES = MEDIA_FILE_STREAM_FRAME_BYTES
const STAT_REVALIDATE_EVERY_CHUNKS = 16
const FILE_CHANGED_ERROR = 'File changed during download. Retry the preview'

export type MobileMediaRangeSource = {
  readonly size: number
  readonly chunkSize: number
  readChunk(offset: number, length: number, signal: AbortSignal): Promise<Uint8Array>
  /** Completes full download reusing the already-verified initial stat (no duplicate stat RPC). */
  downloadAll(
    sink: { append(bytes: Uint8Array): void; finish(): string },
    signal: AbortSignal,
    onProgress: (bytes: number, total: number) => void,
    cachedChunk0?: Uint8Array
  ): Promise<string>
}

const checkActive = (s: AbortSignal): void => {
  if (s.aborted) {
    throw new Error('Media download cancelled')
  }
}
const rpcOpts = (signal: AbortSignal) => ({ failWhenDisconnected: true, timeoutMs: 30_000, signal })
const checkHostOutdated = (reply: RpcResponse): void => {
  if (!reply.ok && isMobileMethodUnavailableError(reply.error.code, reply.error.message)) {
    throw new MobileMediaHostOutdatedError()
  }
}

export async function openMobileFileMediaRangeSource(
  client: MobileFilePreviewRpcSender,
  media: MobileMediaDownloadTarget,
  signal: AbortSignal,
  refreshTerminalArtifactSource?: MobileMediaDownloadOptions['refreshTerminalArtifactSource'],
  /** Streams sequential reads for playback; without it each chunk is its own request. */
  streamClient?: MobileMediaStreamClient
): Promise<MobileMediaRangeSource> {
  let artifact = 'source' in media && media.source === 'terminalArtifact' ? media.artifact : null
  const worktreeParams =
    artifact === null && 'relativePath' in media
      ? { worktree: `id:${media.worktreeId}`, relativePath: media.relativePath }
      : null

  checkActive(signal)
  const opened = await statMobileMediaTarget(
    client,
    media,
    rpcOpts(signal),
    refreshTerminalArtifactSource
  )
  artifact = 'artifact' in opened.target ? opened.target.artifact : null
  const { stat } = opened
  checkActive(signal)
  if (stat.isDirectory || stat.size === 0) {
    throw new Error(
      translate('files.mediaPreview.noPlayableMedia', 'This file has no playable media')
    )
  }
  if (stat.size > MOBILE_MEDIA_MAX_BYTES) {
    throw new MobileMediaTooLargeError()
  }

  const verifyStatUnchanged = async (checkSignal: AbortSignal, a = artifact): Promise<void> => {
    const statTarget: MobileMediaDownloadTarget = a
      ? { source: 'terminalArtifact', artifact: a }
      : media
    const { stat: latest } = await statMobileMediaTarget(client, statTarget, rpcOpts(checkSignal))
    checkActive(checkSignal)
    if (latest.isDirectory || !sameMediaFileVersion(latest, stat)) {
      throw new Error(FILE_CHANGED_ERROR)
    }
  }

  const requestChunk = (offset: number, length: number, s: AbortSignal) =>
    artifact
      ? terminalArtifactChunkRead.request(
          client,
          { ...artifactParams(artifact), offset, length },
          rpcOpts(s)
        )
      : chunkRead.request(client, { ...worktreeParams!, offset, length }, rpcOpts(s))

  let chunksSinceStat = 0
  let changed: Error | null = null
  // Runs beside the reads, which fail once it finds another version.
  const recheckVersion = (checkSignal: AbortSignal): void => {
    chunksSinceStat = 0
    verifyStatUnchanged(checkSignal).catch((error: unknown) => {
      if (error instanceof Error && error.message === FILE_CHANGED_ERROR) {
        changed = error
      }
    })
  }
  const fetchSingleChunk = async (offset: number, length: number, chunkSignal: AbortSignal) => {
    checkActive(chunkSignal)
    let chunkReply = await requestChunk(offset, length, chunkSignal)
    if (!chunkReply.ok && artifact && refreshTerminalArtifactSource) {
      const refreshed = await refreshTerminalArtifactSource(artifact, chunkReply.error, chunkSignal)
      checkActive(chunkSignal)
      if (refreshed) {
        await verifyStatUnchanged(chunkSignal, refreshed)
        artifact = refreshed
        chunksSinceStat = 0
        chunkReply = await requestChunk(offset, length, chunkSignal)
      }
    }
    checkHostOutdated(chunkReply)
    const chunk = artifact
      ? terminalArtifactChunkRead.interpret(chunkReply)
      : chunkRead.interpret(chunkReply)
    checkActive(chunkSignal)
    if (
      (chunk.size !== undefined && chunk.size !== stat.size) ||
      (chunk.mtime !== undefined && chunk.mtime !== stat.mtime) ||
      (chunk.ctime !== undefined && stat.ctime !== undefined && chunk.ctime !== stat.ctime)
    ) {
      throw new Error(FILE_CHANGED_ERROR)
    }
    const bytes = decodeChunkBase64(chunk.contentBase64)
    const earlyEof = chunk.eof && offset + chunk.bytesRead < stat.size
    if (bytes.byteLength !== chunk.bytesRead || chunk.bytesRead > length || earlyEof) {
      throw new Error(FILE_CHANGED_ERROR)
    }
    return { bytes, eof: chunk.eof }
  }
  const readChunk = async (offset: number, length: number, chunkSignal: AbortSignal) => {
    if (changed) {
      throw changed
    }
    const first = await fetchSingleChunk(offset, length, chunkSignal)
    let out = first.bytes
    if (out.byteLength < length) {
      if (first.eof || out.byteLength === 0) {
        throw new Error(FILE_CHANGED_ERROR)
      }
      const full = new Uint8Array(length)
      full.set(out, 0)
      for (let received = out.byteLength; received < length;) {
        const part = await fetchSingleChunk(offset + received, length - received, chunkSignal)
        const count = part.bytes.byteLength
        if (count === 0 || (part.eof && received + count < length)) {
          throw new Error(FILE_CHANGED_ERROR)
        }
        full.set(part.bytes, received)
        received += count
      }
      out = full
    }
    chunksSinceStat += 1
    if (chunksSinceStat >= STAT_REVALIDATE_EVERY_CHUNKS) {
      recheckVersion(chunkSignal)
    }
    return out
  }
  const streamed = streamClient
    ? createStreamedChunkReader({
        client: streamClient,
        version: stat,
        request: () =>
          artifact
            ? remoteFileRequest(`id:${artifact.worktreeId}`, artifact, 'readStream')
            : remoteFileRequest(worktreeParams!.worktree, worktreeParams!, 'readStream'),
        readChunk
      })
    : null
  if (streamed) {
    signal.addEventListener('abort', streamed.close, { once: true })
  }
  return {
    size: stat.size,
    chunkSize: PROGRESSIVE_FILE_CHUNK_BYTES,
    readChunk: streamed?.readChunk ?? readChunk,
    downloadAll: async (sink, downloadSignal, onProgress, cachedChunk0) => {
      let offset = 0
      if (cachedChunk0?.byteLength === Math.min(PROGRESSIVE_FILE_CHUNK_BYTES, stat.size)) {
        sink.append(cachedChunk0)
        offset = cachedChunk0.byteLength
        onProgress(offset, stat.size)
      }
      while (offset < stat.size) {
        checkActive(downloadSignal)
        const chunkLen = Math.min(MOBILE_MEDIA_CHUNK_BYTES, stat.size - offset)
        const bytes = await readChunk(offset, chunkLen, downloadSignal)
        sink.append(bytes)
        offset += bytes.byteLength
        onProgress(offset, stat.size)
      }
      await verifyStatUnchanged(downloadSignal)
      checkActive(downloadSignal)
      return sink.finish()
    }
  }
}
