import * as z from 'zod'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import type { MobileWorktreeFileMedia } from './mobile-file-media'
import type { MobileTerminalArtifactPreviewSource } from '../terminal-artifacts/mobile-terminal-artifact-grant-refresh'
import type { RpcFailure } from '../../transport/rpc/rpc-wire-types'
import { isMobileMethodUnavailableError } from '../../transport/rpc/mobile-method-unavailable'
import { decodeCanonicalBase64Bytes } from '../../transport/encryption/base64-byte-codec'
import { pairedE2EENativeCodec } from '../../transport/encryption/paired-e2ee-native-codec'
import {
  MobileMediaChangedError,
  MobileMediaEmptyError,
  MobileMediaHostOutdatedError,
  MobileMediaTooLargeError,
  throwOnTerminalArtifactGrantRefusal
} from './mobile-file-media-download-errors'

export const MOBILE_MEDIA_CHUNK_BYTES = 384 * 1024
export const MOBILE_MEDIA_MAX_BYTES = 256 * 1024 * 1024

const mediaStatSchema = z.looseObject({
  size: z.number().int().nonnegative(),
  isDirectory: z.boolean(),
  mtime: z.number().finite(),
  ctime: z.number().finite().optional()
})

const mediaChunkSchema = z.looseObject({
  contentBase64: z.string().max((MOBILE_MEDIA_CHUNK_BYTES * 4) / 3),
  bytesRead: z.number().int().min(0).max(MOBILE_MEDIA_CHUNK_BYTES),
  eof: z.boolean()
})

const statRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.media-preview-stat',
    method: 'files.stat',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('media-file-stat', mediaStatSchema)
  })
)
const chunkRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.media-preview-chunk',
    method: 'files.readChunk',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('media-file-chunk', mediaChunkSchema)
  })
)
const terminalArtifactStatRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.terminal-artifact-media-stat',
    method: 'files.statTerminalArtifact',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('media-file-stat', mediaStatSchema)
  })
)
const terminalArtifactChunkRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.terminal-artifact-media-chunk',
    method: 'files.readTerminalArtifactChunk',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('media-file-chunk', mediaChunkSchema)
  })
)

export type MobileMediaDownloadTarget =
  | Pick<MobileWorktreeFileMedia, 'worktreeId' | 'relativePath'>
  | { source: 'terminalArtifact'; artifact: MobileTerminalArtifactPreviewSource }

export type MobileMediaSink = {
  append(bytes: Uint8Array): void
  finish(): string
  dispose(): void
}

export type MobileMediaStat = {
  size: number
  mtime: number
  ctime?: number
}

export type MobileMediaDownloadOptions = {
  /** A file being shared may be empty; a preview has nothing to play then. */
  allowEmpty?: boolean
  /** Error text shown when the file is empty or a directory (defaults to media wording). */
  emptyMessage?: string
  /** Return an already-staged URI when stat proves the remote file has not changed. */
  reuseCached?: (stat: MobileMediaStat) => string | null | Promise<string | null>
  /** Report the verified final stat right before returning a newly downloaded URI. */
  onCompletedStat?: (stat: MobileMediaStat) => void
  /** Cap below the 256 MB media ceiling (e.g. chunked image previews). */
  maxBytes?: number
  /** Observe each decoded chunk before finish, e.g. to validate raster image headers. */
  onChunk?: (bytes: Uint8Array) => void
  /** Run after all chunks are written and verified, before finish() exposes the URI. */
  beforeFinish?: () => void
  /** Renew a stale terminal-artifact grant when stat refuses it. */
  refreshTerminalArtifactSource?: (
    source: MobileTerminalArtifactPreviewSource,
    refusal: RpcFailure['error']
  ) => Promise<MobileTerminalArtifactPreviewSource | null>
}

export async function downloadMobileFileMedia(
  client: MobileFilePreviewRpcSender,
  media: MobileMediaDownloadTarget,
  sink: MobileMediaSink | (() => MobileMediaSink),
  signal: AbortSignal,
  onProgress: (bytes: number, total: number) => void,
  download: MobileMediaDownloadOptions = {}
): Promise<string> {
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
  const interpretStat = (reply: Awaited<ReturnType<typeof requestStat>>) =>
    activeArtifact ? terminalArtifactStatRead.interpret(reply) : statRead.interpret(reply)
  const requestChunk = (offset: number, length: number) =>
    activeArtifact
      ? terminalArtifactChunkRead.request(
          client,
          { ...artifactParams(activeArtifact), offset, length },
          options
        )
      : chunkRead.request(client, { ...worktreeParams!, offset, length }, options)
  const interpretChunk = (reply: Awaited<ReturnType<typeof requestChunk>>) =>
    activeArtifact ? terminalArtifactChunkRead.interpret(reply) : chunkRead.interpret(reply)

  let activeSink: MobileMediaSink | null = typeof sink === 'function' ? null : sink
  let finished = false
  const disposeActiveSink = () => {
    if (!finished && activeSink) {
      activeSink.dispose()
      activeSink = null
    }
  }
  signal.addEventListener('abort', disposeActiveSink, { once: true })
  try {
    checkDownloadActive(signal)
    let statReply = await requestStat()
    let renewed = false
    if (!statReply.ok && activeArtifact && download.refreshTerminalArtifactSource) {
      const refreshed = await download.refreshTerminalArtifactSource(
        activeArtifact,
        statReply.error
      )
      if (refreshed && !signal.aborted) {
        activeArtifact = refreshed
        renewed = true
        statReply = await requestStat()
      }
    }
    if (
      !statReply.ok &&
      isMobileMethodUnavailableError(statReply.error.code, statReply.error.message)
    ) {
      throw new MobileMediaHostOutdatedError()
    }
    checkDownloadActive(signal)
    // Before any byte is read, a grant that could not be renewed is dead even when it was only stale.
    throwOnTerminalArtifactGrantRefusal(activeArtifact !== null, statReply, renewed)
    const stat = interpretStat(statReply)
    checkDownloadActive(signal)
    if (stat.isDirectory) {
      throw new Error(download.emptyMessage ?? 'This file has no playable media')
    }
    if (stat.size === 0 && !download.allowEmpty) {
      throw new MobileMediaEmptyError(download.emptyMessage ?? 'This file has no playable media')
    }
    const maxBytes = download.maxBytes ?? MOBILE_MEDIA_MAX_BYTES
    if (stat.size > maxBytes) {
      throw new MobileMediaTooLargeError(
        maxBytes === MOBILE_MEDIA_MAX_BYTES
          ? undefined
          : `Files larger than ${Math.round(maxBytes / (1024 * 1024))} MB cannot be previewed on mobile`
      )
    }
    const cachedUri = await download.reuseCached?.({
      size: stat.size,
      mtime: stat.mtime,
      ctime: stat.ctime
    })
    checkDownloadActive(signal)
    if (cachedUri !== null && cachedUri !== undefined) {
      finished = true
      return cachedUri
    }
    if (activeSink === null && typeof sink === 'function') {
      activeSink = sink()
      checkDownloadActive(signal)
    }
    if (activeSink === null) {
      throw new Error('Media sink is unavailable')
    }
    let offset = 0
    while (offset < stat.size) {
      checkDownloadActive(signal)
      const length = Math.min(MOBILE_MEDIA_CHUNK_BYTES, stat.size - offset)
      const chunkReply = await requestChunk(offset, length)
      if (
        !chunkReply.ok &&
        isMobileMethodUnavailableError(chunkReply.error.code, chunkReply.error.message)
      ) {
        throw new MobileMediaHostOutdatedError()
      }
      throwOnTerminalArtifactGrantRefusal(activeArtifact !== null, chunkReply, true)
      const chunk = interpretChunk(chunkReply)
      checkDownloadActive(signal)
      const bytes = decodeChunkBase64(chunk.contentBase64)
      if (
        bytes.byteLength !== chunk.bytesRead ||
        chunk.bytesRead === 0 ||
        chunk.bytesRead > length ||
        (chunk.eof && offset + chunk.bytesRead !== stat.size)
      ) {
        throw new MobileMediaChangedError()
      }
      download.onChunk?.(bytes)
      activeSink.append(bytes)
      offset += chunk.bytesRead
      onProgress(offset, stat.size)
    }
    const latestReply = await requestStat()
    throwOnTerminalArtifactGrantRefusal(activeArtifact !== null, latestReply, true)
    const latest = interpretStat(latestReply)
    checkDownloadActive(signal)
    if (
      latest.isDirectory ||
      latest.size !== stat.size ||
      latest.mtime !== stat.mtime ||
      (stat.ctime !== undefined && latest.ctime !== stat.ctime)
    ) {
      throw new MobileMediaChangedError()
    }
    download.beforeFinish?.()
    download.onCompletedStat?.({ size: latest.size, mtime: latest.mtime, ctime: latest.ctime })
    const uri = activeSink.finish()
    finished = true
    return uri
  } catch (error) {
    disposeActiveSink()
    throw error
  } finally {
    signal.removeEventListener('abort', disposeActiveSink)
  }
}

/** The file's size, for display only: null when the host can't say (older host, dead grant). */
export async function readMobileFileMediaSize(
  client: MobileFilePreviewRpcSender,
  media: MobileMediaDownloadTarget,
  signal: AbortSignal
): Promise<number | null> {
  const options = { failWhenDisconnected: true, timeoutMs: 15_000, signal }
  try {
    const stat =
      'source' in media && media.source === 'terminalArtifact'
        ? terminalArtifactStatRead.interpret(
            await terminalArtifactStatRead.request(
              client,
              {
                worktree: `id:${media.artifact.worktreeId}`,
                absolutePath: media.artifact.absolutePath,
                grantId: media.artifact.grantId
              },
              options
            )
          )
        : 'relativePath' in media
          ? statRead.interpret(
              await statRead.request(
                client,
                { worktree: `id:${media.worktreeId}`, relativePath: media.relativePath },
                options
              )
            )
          : null
    return stat && !stat.isDirectory ? stat.size : null
  } catch {
    return null
  }
}

function decodeChunkBase64(value: string): Uint8Array {
  const native = pairedE2EENativeCodec()
  const bytes = native ? native.decodeBase64(value) : decodeCanonicalBase64Bytes(value)
  if (!bytes) {
    throw new Error('File chunk is not valid base64')
  }
  return bytes
}

function checkDownloadActive(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new Error('Media download cancelled')
  }
}
