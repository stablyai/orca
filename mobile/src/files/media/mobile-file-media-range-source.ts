// Stats a workspace/terminal-artifact file and exposes a range reader for progressive playback.

import { MAX_FILE_RANGE_READ_BYTES } from '../../../../src/shared/file-content/file-range-read'
import { translate } from '../../i18n/mobile-i18n'
import { isMobileMethodUnavailableError } from '../../transport/rpc/mobile-method-unavailable'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import type { MobileTerminalArtifactPreviewSource } from '../terminal-artifacts/mobile-terminal-artifact-grant-refresh'
import {
  chunkRead,
  decodeChunkBase64,
  MOBILE_MEDIA_CHUNK_BYTES,
  MOBILE_MEDIA_MAX_BYTES,
  MobileMediaHostOutdatedError,
  MobileMediaTooLargeError,
  statRead,
  terminalArtifactChunkRead,
  terminalArtifactStatRead,
  type MobileMediaDownloadOptions,
  type MobileMediaDownloadTarget
} from './mobile-file-media-download'

// Keep 2 concurrent range replies (~683 KiB) safely under the 1 MiB relay queue and desktop gzip soft cap.
const PROGRESSIVE_FILE_CHUNK_BYTES = Math.floor(MAX_FILE_RANGE_READ_BYTES / 3) * 3
const STAT_REVALIDATE_EVERY_CHUNKS = 16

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

function checkActive(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new Error('Media download cancelled')
  }
}

export async function openMobileFileMediaRangeSource(
  client: MobileFilePreviewRpcSender,
  media: MobileMediaDownloadTarget,
  signal: AbortSignal,
  refreshTerminalArtifactSource?: MobileMediaDownloadOptions['refreshTerminalArtifactSource']
): Promise<MobileMediaRangeSource> {
  const options = { failWhenDisconnected: true, timeoutMs: 30_000, signal }
  let activeArtifact =
    'source' in media && media.source === 'terminalArtifact' ? media.artifact : null
  const worktreeParams =
    activeArtifact === null && 'relativePath' in media
      ? { worktree: `id:${media.worktreeId}`, relativePath: media.relativePath }
      : null
  const artifactParams = (artifact: MobileTerminalArtifactPreviewSource) => ({
    worktree: `id:${artifact.worktreeId}`,
    absolutePath: artifact.absolutePath,
    grantId: artifact.grantId
  })
  const requestStat = () =>
    activeArtifact
      ? terminalArtifactStatRead.request(client, artifactParams(activeArtifact), options)
      : statRead.request(client, worktreeParams!, options)
  checkActive(signal)
  let statReply = await requestStat()
  if (!statReply.ok && activeArtifact && refreshTerminalArtifactSource) {
    const refreshed = await refreshTerminalArtifactSource(activeArtifact, statReply.error)
    if (refreshed && !signal.aborted) {
      activeArtifact = refreshed
      statReply = await requestStat()
    }
  }
  if (
    !statReply.ok &&
    isMobileMethodUnavailableError(statReply.error.code, statReply.error.message)
  ) {
    throw new MobileMediaHostOutdatedError()
  }
  const stat = activeArtifact
    ? terminalArtifactStatRead.interpret(statReply)
    : statRead.interpret(statReply)
  checkActive(signal)
  if (stat.isDirectory || stat.size === 0) {
    throw new Error(
      translate('files.mediaPreview.noPlayableMedia', 'This file has no playable media')
    )
  }
  if (stat.size > MOBILE_MEDIA_MAX_BYTES) {
    throw new MobileMediaTooLargeError()
  }
  let pinnedArtifact = activeArtifact
  const verifyStatUnchanged = async (
    checkSignal: AbortSignal,
    artifact = pinnedArtifact
  ): Promise<void> => {
    const statOptions = { failWhenDisconnected: true, timeoutMs: 30_000, signal: checkSignal }
    const latestReply = artifact
      ? await terminalArtifactStatRead.request(client, artifactParams(artifact), statOptions)
      : await statRead.request(client, worktreeParams!, statOptions)
    const latest = artifact
      ? terminalArtifactStatRead.interpret(latestReply)
      : statRead.interpret(latestReply)
    checkActive(checkSignal)
    if (
      latest.isDirectory ||
      latest.size !== stat.size ||
      latest.mtime !== stat.mtime ||
      (stat.ctime !== undefined && latest.ctime !== stat.ctime)
    ) {
      throw new Error('File changed during download. Retry the preview')
    }
  }
  let chunksSinceStat = 0
  const readChunk = async (
    offset: number,
    length: number,
    chunkSignal: AbortSignal
  ): Promise<Uint8Array> => {
    checkActive(chunkSignal)
    const chunkOptions = { failWhenDisconnected: true, timeoutMs: 30_000, signal: chunkSignal }
    const requestChunk = () =>
      pinnedArtifact
        ? terminalArtifactChunkRead.request(
            client,
            { ...artifactParams(pinnedArtifact), offset, length },
            chunkOptions
          )
        : chunkRead.request(client, { ...worktreeParams!, offset, length }, chunkOptions)
    let chunkReply = await requestChunk()
    if (!chunkReply.ok && pinnedArtifact && refreshTerminalArtifactSource) {
      const refreshed = await refreshTerminalArtifactSource(pinnedArtifact, chunkReply.error)
      if (refreshed && !chunkSignal.aborted) {
        await verifyStatUnchanged(chunkSignal, refreshed)
        pinnedArtifact = refreshed
        chunksSinceStat = 0
        chunkReply = await requestChunk()
      }
    }
    if (
      !chunkReply.ok &&
      isMobileMethodUnavailableError(chunkReply.error.code, chunkReply.error.message)
    ) {
      throw new MobileMediaHostOutdatedError()
    }
    const chunk = pinnedArtifact
      ? terminalArtifactChunkRead.interpret(chunkReply)
      : chunkRead.interpret(chunkReply)
    checkActive(chunkSignal)
    const bytes = decodeChunkBase64(chunk.contentBase64)
    if (bytes.byteLength !== chunk.bytesRead || chunk.bytesRead !== length) {
      throw new Error('File changed during download. Retry the preview')
    }
    chunksSinceStat += 1
    if (chunksSinceStat >= STAT_REVALIDATE_EVERY_CHUNKS) {
      chunksSinceStat = 0
      await verifyStatUnchanged(chunkSignal)
    }
    return bytes
  }
  return {
    size: stat.size,
    chunkSize: PROGRESSIVE_FILE_CHUNK_BYTES,
    readChunk,
    downloadAll: async (sink, downloadSignal, onProgress, cachedChunk0) => {
      let offset = 0
      if (
        cachedChunk0 &&
        cachedChunk0.byteLength === Math.min(PROGRESSIVE_FILE_CHUNK_BYTES, stat.size)
      ) {
        sink.append(cachedChunk0)
        offset = cachedChunk0.byteLength
        onProgress(offset, stat.size)
      }
      while (offset < stat.size) {
        checkActive(downloadSignal)
        const length = Math.min(MOBILE_MEDIA_CHUNK_BYTES, stat.size - offset)
        const bytes = await readChunk(offset, length, downloadSignal)
        sink.append(bytes)
        offset += bytes.byteLength
        onProgress(offset, stat.size)
      }
      await verifyStatUnchanged(downloadSignal)
      return sink.finish()
    }
  }
}
