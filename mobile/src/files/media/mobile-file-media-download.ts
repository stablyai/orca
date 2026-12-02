import * as z from 'zod'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import type { MobileFileMedia } from './mobile-file-media'
import { isMobileMethodUnavailableError } from '../../transport/rpc/mobile-method-unavailable'
import { decodeBase64Bytes } from '../../transport/encryption/base64-byte-codec'

export const MOBILE_MEDIA_CHUNK_BYTES = 384 * 1024
export const MOBILE_MEDIA_MAX_BYTES = 256 * 1024 * 1024

const statReply = z.looseObject({
  size: z.number().int().nonnegative(),
  isDirectory: z.boolean(),
  mtime: z.number().finite(),
  ctime: z.number().finite().optional()
})
const chunkReply = z.looseObject({
  contentBase64: z
    .string()
    .max((MOBILE_MEDIA_CHUNK_BYTES * 4) / 3)
    .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
  bytesRead: z.number().int().min(0).max(MOBILE_MEDIA_CHUNK_BYTES),
  eof: z.boolean()
})

const statRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.media-preview-stat',
    method: 'files.stat',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('media-file-stat', statReply)
  })
)
const chunkRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.media-preview-chunk',
    method: 'files.readChunk',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('media-file-chunk', chunkReply)
  })
)
// A host file outside every workspace, read through the grant the host issued when it was opened.
const artifactStatRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.artifact-download-stat',
    method: 'files.statTerminalArtifact',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('artifact-file-stat', statReply)
  })
)
const artifactChunkRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.artifact-download-chunk',
    method: 'files.readTerminalArtifactChunk',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('artifact-file-chunk', chunkReply)
  })
)

/** A workspace file, or a host file outside every workspace that a grant lets this client read. */
export type MobileHostFileAddress =
  | Pick<MobileFileMedia, 'worktreeId' | 'relativePath'>
  | { worktreeId: string; absolutePath: string; grantId: string }

function hostFileReads(client: MobileFilePreviewRpcSender, file: MobileHostFileAddress) {
  const options = { failWhenDisconnected: true, timeoutMs: 30_000 }
  if ('grantId' in file) {
    const params = {
      worktree: `id:${file.worktreeId}`,
      absolutePath: file.absolutePath,
      grantId: file.grantId
    }
    return {
      stat: () => artifactStatRead.request(client, params, options),
      interpretStat: artifactStatRead.interpret,
      chunk: (offset: number, length: number) =>
        artifactChunkRead.request(client, { ...params, offset, length }, options),
      interpretChunk: artifactChunkRead.interpret
    }
  }
  const params = { worktree: `id:${file.worktreeId}`, relativePath: file.relativePath }
  return {
    stat: () => statRead.request(client, params, options),
    interpretStat: statRead.interpret,
    chunk: (offset: number, length: number) =>
      chunkRead.request(client, { ...params, offset, length }, options),
    interpretChunk: chunkRead.interpret
  }
}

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

export async function downloadMobileFileMedia(
  client: MobileFilePreviewRpcSender,
  media: MobileHostFileAddress,
  sink: MobileMediaSink,
  signal: AbortSignal,
  onProgress: (bytes: number, total: number) => void,
  /** A file being shared may be empty; a preview has nothing to play then. */
  download: { allowEmpty?: boolean } = {}
): Promise<string> {
  const reads = hostFileReads(client, media)
  try {
    checkDownloadActive(signal)
    const firstStat = await reads.stat()
    if (
      !firstStat.ok &&
      isMobileMethodUnavailableError(firstStat.error.code, firstStat.error.message)
    ) {
      throw new MobileMediaHostOutdatedError()
    }
    const stat = reads.interpretStat(firstStat)
    checkDownloadActive(signal)
    if (stat.isDirectory || (stat.size === 0 && !download.allowEmpty)) {
      throw new Error('This file has no playable media')
    }
    if (stat.size > MOBILE_MEDIA_MAX_BYTES) {
      throw new MobileMediaTooLargeError()
    }
    let offset = 0
    while (offset < stat.size) {
      checkDownloadActive(signal)
      const length = Math.min(MOBILE_MEDIA_CHUNK_BYTES, stat.size - offset)
      const chunk = reads.interpretChunk(await reads.chunk(offset, length))
      checkDownloadActive(signal)
      const bytes = decodeBase64Bytes(chunk.contentBase64)
      if (
        bytes.byteLength !== chunk.bytesRead ||
        chunk.bytesRead === 0 ||
        chunk.bytesRead > length ||
        (chunk.eof && offset + chunk.bytesRead !== stat.size)
      ) {
        throw new Error('File changed during download. Retry the preview')
      }
      sink.append(bytes)
      offset += chunk.bytesRead
      onProgress(offset, stat.size)
    }
    const latest = reads.interpretStat(await reads.stat())
    checkDownloadActive(signal)
    if (
      latest.isDirectory ||
      latest.size !== stat.size ||
      latest.mtime !== stat.mtime ||
      (stat.ctime !== undefined && latest.ctime !== stat.ctime)
    ) {
      throw new Error('File changed during download. Retry the preview')
    }
    return sink.finish()
  } catch (error) {
    sink.dispose()
    throw error
  }
}

function checkDownloadActive(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new Error('Media download cancelled')
  }
}
