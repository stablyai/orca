import * as z from 'zod'
import { MEDIA_PREVIEW_MAX_BYTES } from '../../../../src/shared/file-preview/media-mime-types'
import { salvagedOptional } from '../../../../src/shared/validation/zod-salvage'
import { translate } from '../../i18n/mobile-i18n'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import type { MobileWorktreeFileMedia } from './mobile-file-media'
import type { MobileTerminalArtifactPreviewSource } from '../terminal-artifacts/mobile-terminal-artifact-grant-refresh'
import type { RpcFailure } from '../../transport/rpc/rpc-wire-types'
import type { SendRequestOptions } from '../../transport/rpc/unvalidated-rpc-request-port'
import { isMobileMethodUnavailableError } from '../../transport/rpc/mobile-method-unavailable'
import { decodeCanonicalBase64Bytes } from '../../transport/encryption/base64-byte-codec'
import { pairedE2EENativeCodec } from '../../transport/encryption/paired-e2ee-native-codec'

export const MOBILE_MEDIA_CHUNK_BYTES = 384 * 1024
export const MOBILE_MEDIA_MAX_BYTES = MEDIA_PREVIEW_MAX_BYTES

const mediaStatSchema = z.looseObject({
  size: z.number().int().nonnegative(),
  isDirectory: z.boolean(),
  mtime: z.number().finite(),
  ctime: z.number().finite().optional()
})

const mediaChunkSchema = z.looseObject({
  contentBase64: z.string().max((MOBILE_MEDIA_CHUNK_BYTES * 4) / 3),
  bytesRead: z.number().int().min(0).max(MOBILE_MEDIA_CHUNK_BYTES),
  eof: z.boolean(),
  size: salvagedOptional('size', z.number().int().nonnegative()),
  mtime: salvagedOptional('mtime', z.number().finite()),
  ctime: salvagedOptional('ctime', z.number().finite())
})

export const statRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.media-preview-stat',
    method: 'files.stat',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('media-file-stat', mediaStatSchema)
  })
)
export const chunkRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.media-preview-chunk',
    method: 'files.readChunk',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('media-file-chunk', mediaChunkSchema)
  })
)
export const terminalArtifactStatRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.terminal-artifact-media-stat',
    method: 'files.statTerminalArtifact',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('media-file-stat', mediaStatSchema)
  })
)
export const terminalArtifactChunkRead = bindDeferredRpcOperation(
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
  append(bytes: Uint8Array): void | Promise<void>
  finish(): string
  dispose(): void
}

// Typed so the shell can tell the page an update is needed; retrying cannot help.
export class MobileMediaHostOutdatedError extends Error {
  constructor() {
    super('Update Orca on your desktop to preview media files on mobile')
    this.name = 'MobileMediaHostOutdatedError'
  }
}

// Typed so the shell can name the limit to the page; retrying cannot help.
export class MobileMediaTooLargeError extends Error {
  constructor(
    message = translate(
      'files.mediaPreview.tooLarge',
      'Files larger than {{max}} MB cannot be previewed on mobile',
      { max: Math.round(MOBILE_MEDIA_MAX_BYTES / (1024 * 1024)) }
    )
  ) {
    super(message)
    this.name = 'MobileMediaTooLargeError'
  }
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
    refusal: RpcFailure['error'],
    signal?: AbortSignal
  ) => Promise<MobileTerminalArtifactPreviewSource | null>
}

export const artifactParams = (artifact: MobileTerminalArtifactPreviewSource) => ({
  worktree: `id:${artifact.worktreeId}`,
  absolutePath: artifact.absolutePath,
  grantId: artifact.grantId
})

/** Stats a media target, renewing a stale terminal-artifact grant once; returns the target the stat used. */
export async function statMobileMediaTarget(
  client: MobileFilePreviewRpcSender,
  target: MobileMediaDownloadTarget,
  options: SendRequestOptions,
  refreshTerminalArtifactSource?: MobileMediaDownloadOptions['refreshTerminalArtifactSource']
) {
  const requestStat = (current: MobileMediaDownloadTarget) =>
    'artifact' in current
      ? terminalArtifactStatRead.request(client, artifactParams(current.artifact), options)
      : statRead.request(
          client,
          { worktree: `id:${current.worktreeId}`, relativePath: current.relativePath },
          options
        )
  let active = target
  let reply = await requestStat(active)
  if (!reply.ok && 'artifact' in active && refreshTerminalArtifactSource) {
    const refreshed = await refreshTerminalArtifactSource(
      active.artifact,
      reply.error,
      options.signal
    )
    if (refreshed && !options.signal?.aborted) {
      active = { source: 'terminalArtifact', artifact: refreshed }
      reply = await requestStat(active)
    }
  }
  if (!reply.ok && isMobileMethodUnavailableError(reply.error.code, reply.error.message)) {
    throw new MobileMediaHostOutdatedError()
  }
  const stat =
    'artifact' in active ? terminalArtifactStatRead.interpret(reply) : statRead.interpret(reply)
  return { stat, target: active }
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
    const opened = await statMobileMediaTarget(
      client,
      media,
      options,
      download.refreshTerminalArtifactSource
    )
    activeArtifact = 'artifact' in opened.target ? opened.target.artifact : null
    const { stat } = opened
    checkDownloadActive(signal)
    if (stat.isDirectory || (stat.size === 0 && !download.allowEmpty)) {
      throw new Error(
        download.emptyMessage ??
          translate('files.mediaPreview.noPlayableMedia', 'This file has no playable media')
      )
    }
    const maxBytes = download.maxBytes ?? MOBILE_MEDIA_MAX_BYTES
    if (stat.size > maxBytes) {
      throw new MobileMediaTooLargeError(
        maxBytes === MOBILE_MEDIA_MAX_BYTES
          ? undefined
          : translate(
              'files.mediaPreview.tooLarge',
              'Files larger than {{max}} MB cannot be previewed on mobile',
              { max: Math.round(maxBytes / (1024 * 1024)) }
            )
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
      const chunk = interpretChunk(chunkReply)
      checkDownloadActive(signal)
      const bytes = decodeChunkBase64(chunk.contentBase64)
      if (
        bytes.byteLength !== chunk.bytesRead ||
        chunk.bytesRead === 0 ||
        chunk.bytesRead > length ||
        (chunk.eof && offset + chunk.bytesRead !== stat.size)
      ) {
        throw new Error('File changed during download. Retry the preview')
      }
      download.onChunk?.(bytes)
      await activeSink.append(bytes)
      offset += chunk.bytesRead
      onProgress(offset, stat.size)
    }
    const { stat: latest } = await statMobileMediaTarget(client, opened.target, options)
    checkDownloadActive(signal)
    if (
      latest.isDirectory ||
      latest.size !== stat.size ||
      latest.mtime !== stat.mtime ||
      (stat.ctime !== undefined && latest.ctime !== stat.ctime)
    ) {
      throw new Error('File changed during download. Retry the preview')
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

export function decodeChunkBase64(value: string): Uint8Array {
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
