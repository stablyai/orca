import * as z from 'zod'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import type { MobileFileMedia } from './mobile-file-media'
import { isMobileMethodUnavailableError } from '../../transport/rpc/mobile-method-unavailable'
import { decodeCanonicalBase64Bytes } from '../../transport/encryption/base64-byte-codec'
import { pairedE2EENativeCodec } from '../../transport/encryption/paired-e2ee-native-codec'

export const MOBILE_MEDIA_CHUNK_BYTES = 384 * 1024
export const MOBILE_MEDIA_MAX_BYTES = 256 * 1024 * 1024

const statRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.media-preview-stat',
    method: 'files.stat',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'media-file-stat',
      z.looseObject({
        size: z.number().int().nonnegative(),
        isDirectory: z.boolean(),
        mtime: z.number().finite(),
        ctime: z.number().finite().optional()
      })
    )
  })
)
const chunkRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.media-preview-chunk',
    method: 'files.readChunk',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'media-file-chunk',
      z.looseObject({
        contentBase64: z.string().max((MOBILE_MEDIA_CHUNK_BYTES * 4) / 3),
        bytesRead: z.number().int().min(0).max(MOBILE_MEDIA_CHUNK_BYTES),
        eof: z.boolean()
      })
    )
  })
)

export type MobileMediaSink = {
  append(bytes: Uint8Array): void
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
  constructor() {
    super('Files larger than 256 MB cannot be previewed on mobile')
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
  /** Return an already-staged URI when stat proves the remote file has not changed. */
  reuseCached?: (stat: MobileMediaStat) => string | null | Promise<string | null>
  /** Report the verified final stat right before returning a newly downloaded URI. */
  onCompletedStat?: (stat: MobileMediaStat) => void
}

export async function downloadMobileFileMedia(
  client: MobileFilePreviewRpcSender,
  media: Pick<MobileFileMedia, 'worktreeId' | 'relativePath'>,
  sink: MobileMediaSink | (() => MobileMediaSink),
  signal: AbortSignal,
  onProgress: (bytes: number, total: number) => void,
  download: MobileMediaDownloadOptions = {}
): Promise<string> {
  const params = { worktree: `id:${media.worktreeId}`, relativePath: media.relativePath }
  const options = { failWhenDisconnected: true, timeoutMs: 30_000, signal }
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
    const statReply = await statRead.request(client, params, options)
    if (
      !statReply.ok &&
      isMobileMethodUnavailableError(statReply.error.code, statReply.error.message)
    ) {
      throw new MobileMediaHostOutdatedError()
    }
    const stat = statRead.interpret(statReply)
    checkDownloadActive(signal)
    if (stat.isDirectory || (stat.size === 0 && !download.allowEmpty)) {
      throw new Error('This file has no playable media')
    }
    if (stat.size > MOBILE_MEDIA_MAX_BYTES) {
      throw new MobileMediaTooLargeError()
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
      const chunk = chunkRead.interpret(
        await chunkRead.request(client, { ...params, offset, length }, options)
      )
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
      activeSink.append(bytes)
      offset += chunk.bytesRead
      onProgress(offset, stat.size)
    }
    const latest = statRead.interpret(await statRead.request(client, params, options))
    checkDownloadActive(signal)
    if (
      latest.isDirectory ||
      latest.size !== stat.size ||
      latest.mtime !== stat.mtime ||
      (stat.ctime !== undefined && latest.ctime !== stat.ctime)
    ) {
      throw new Error('File changed during download. Retry the preview')
    }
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
