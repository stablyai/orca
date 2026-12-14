// Stats a workspace/terminal-artifact file and exposes a range reader for progressive playback.

import { MAX_FILE_RANGE_READ_BYTES } from '../../../../src/shared/file-content/file-range-read'
import { translate } from '../../i18n/mobile-i18n'
import { isMobileMethodUnavailableError } from '../../transport/rpc/mobile-method-unavailable'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import type { MobileTerminalArtifactPreviewSource } from '../terminal-artifacts/mobile-terminal-artifact-grant-refresh'
import {
  MobileMediaHostOutdatedError,
  MobileMediaTooLargeError
} from './mobile-file-media-download-errors'
import {
  chunkRead,
  decodeChunkBase64,
  MOBILE_MEDIA_CHUNK_BYTES,
  MOBILE_MEDIA_MAX_BYTES,
  statRead,
  terminalArtifactChunkRead,
  terminalArtifactStatRead,
  type MobileMediaDownloadOptions,
  type MobileMediaDownloadTarget
} from './mobile-file-media-download'

// Keep 2 concurrent range replies (~683 KiB) safely under the 1 MiB relay queue and desktop gzip soft cap.
const PROGRESSIVE_FILE_CHUNK_BYTES = Math.floor(MAX_FILE_RANGE_READ_BYTES / 3) * 3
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
  refreshTerminalArtifactSource?: MobileMediaDownloadOptions['refreshTerminalArtifactSource']
): Promise<MobileMediaRangeSource> {
  let artifact = 'source' in media && media.source === 'terminalArtifact' ? media.artifact : null
  const worktreeParams =
    artifact === null && 'relativePath' in media
      ? { worktree: `id:${media.worktreeId}`, relativePath: media.relativePath }
      : null
  const artifactParams = (a: MobileTerminalArtifactPreviewSource) => ({
    worktree: `id:${a.worktreeId}`,
    absolutePath: a.absolutePath,
    grantId: a.grantId
  })
  const requestStat = (s: AbortSignal, a = artifact) =>
    a
      ? terminalArtifactStatRead.request(client, artifactParams(a), rpcOpts(s))
      : statRead.request(client, worktreeParams!, rpcOpts(s))
  const interpretStat = (reply: RpcResponse, a = artifact) =>
    a ? terminalArtifactStatRead.interpret(reply) : statRead.interpret(reply)

  checkActive(signal)
  let statReply = await requestStat(signal)
  if (!statReply.ok && artifact && refreshTerminalArtifactSource) {
    const refreshed = await refreshTerminalArtifactSource(artifact, statReply.error, signal)
    if (refreshed && !signal.aborted) {
      artifact = refreshed
      statReply = await requestStat(signal)
    }
  }
  checkHostOutdated(statReply)
  const stat = interpretStat(statReply)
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
    const latest = interpretStat(await requestStat(checkSignal, a), a)
    checkActive(checkSignal)
    const ctimeMismatch = stat.ctime !== undefined && latest.ctime !== stat.ctime
    if (
      latest.isDirectory ||
      latest.size !== stat.size ||
      latest.mtime !== stat.mtime ||
      ctimeMismatch
    ) {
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
    const bytes = decodeChunkBase64(chunk.contentBase64)
    const earlyEof = chunk.eof && offset + chunk.bytesRead < stat.size
    if (bytes.byteLength !== chunk.bytesRead || chunk.bytesRead > length || earlyEof) {
      throw new Error(FILE_CHANGED_ERROR)
    }
    return { bytes, eof: chunk.eof }
  }
  const readChunk = async (offset: number, length: number, chunkSignal: AbortSignal) => {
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
      await verifyStatUnchanged(chunkSignal)
      chunksSinceStat = 0
    }
    return out
  }
  return {
    size: stat.size,
    chunkSize: PROGRESSIVE_FILE_CHUNK_BYTES,
    readChunk,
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
