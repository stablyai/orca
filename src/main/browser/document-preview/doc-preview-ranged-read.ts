import { MEDIA_FILE_MIME_TYPES } from '../../../shared/file-preview/media-mime-types'
import {
  DOC_PREVIEW_FILE_CHANGED_MESSAGE,
  DOC_PREVIEW_MAX_BINARY_BYTES,
  DOC_PREVIEW_MAX_TEXT_BYTES,
  docPreviewBinaryMimeType,
  isDocPreviewHtmlPath,
  type DocPreviewFileChunk
} from '../../../shared/document-preview/doc-preview-file-access'
import { MAX_FILE_RANGE_READ_BYTES } from '../../../shared/file-content/file-range-read'
import { callRuntimeEnvironment } from '../../ipc/runtime-environments/requests/runtime-environment-transport-routing'
import { getRuntimeEnvironmentRegistryRoot } from '../../ipc/runtime-environments/catalog/runtime-environment-registry-root'
import {
  REMOTE_PREVIEW_UPDATE_REQUIRED_MESSAGE,
  RemotePreviewGrantLapsedError,
  assertRemoteChunkReadsSupported,
  readRemotePreviewChunk,
  readRemotePreviewRange,
  statRemotePreviewFile,
  type GrantedRemoteFilePreviewAddress
} from '../../media/remote-file-preview-reader'
import { getDocPreviewGrant, type DocPreviewGrant } from './doc-preview-grant-registry'
import { docPreviewReadIntent, type DocPreviewReadIntent } from './doc-preview-read-intent'
import type { RuntimeDocPreviewReadParams } from './doc-preview-runtime-read-contract'

const DOC_PREVIEW_CHUNK_TIMEOUT_MS = 15_000
// Why: under files.readDocPreviewChunk's 512 KiB cap, and a multiple of 3 so its base64 has no padding.
const DOC_PREVIEW_CHUNK_BYTES = 384 * 1024
const MEDIA_MIME_TYPES = new Set(Object.values(MEDIA_FILE_MIME_TYPES))

export const RUNTIME_TOO_LARGE_ERROR = 'file_too_large'

/** The range a media response reads first, and its request's cancellation. */
export type DocPreviewMediaRequest = {
  firstRead: { offset: number; length: number }
  signal: AbortSignal
}

/** Reads stop when the request is cancelled or the response closes. */
function mediaReadLifetime(request: DocPreviewMediaRequest): {
  signal: AbortSignal
  close: () => Promise<void>
} {
  const controller = new AbortController()
  return {
    signal: AbortSignal.any([controller.signal, request.signal]),
    close: async () => controller.abort()
  }
}

/** Byte-range access to one preview file, the shape `createMediaRangeResponse` streams. */
export type DocPreviewMediaSource = {
  size: number
  read: (offset: number, length: number) => Promise<Uint8Array>
  close: () => Promise<void>
}

function isDocPreviewFileChunk(value: unknown): value is DocPreviewFileChunk {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const chunk: Partial<Record<keyof DocPreviewFileChunk, unknown>> = value
  return (
    typeof chunk.contentBase64 === 'string' &&
    Number.isSafeInteger(chunk.size) &&
    typeof chunk.mtimeMs === 'number' &&
    typeof chunk.ctimeMs === 'number' &&
    (chunk.mimeType === undefined || typeof chunk.mimeType === 'string')
  )
}

/** One range of a workspace preview file; the host re-authorizes the path on every call. */
export async function readRuntimeDocPreviewChunk(
  environmentId: string,
  params: RuntimeDocPreviewReadParams,
  offset: number,
  length: number,
  options: {
    media?: boolean
    streamHtml?: boolean
    signal: AbortSignal
    intent: DocPreviewReadIntent
  }
): Promise<DocPreviewFileChunk> {
  const { signal, intent, ...mode } = options
  const response = await callRuntimeEnvironment(
    getRuntimeEnvironmentRegistryRoot(),
    environmentId,
    'files.readDocPreviewChunk',
    { ...params, offset, length, ...mode },
    DOC_PREVIEW_CHUNK_TIMEOUT_MS,
    undefined,
    undefined,
    { ...intent, signal }
  )
  if (!response.ok) {
    // Hosts before ranged preview reads keep the one-reply size refusal.
    throw new Error(
      response.error.code === 'method_not_found' ? RUNTIME_TOO_LARGE_ERROR : response.error.message
    )
  }
  if (!isDocPreviewFileChunk(response.result)) {
    throw new Error('The paired machine returned an unreadable file chunk.')
  }
  return response.result
}

function assertGrantLive(grant: DocPreviewGrant): void {
  // Why: a closed preview revokes its grant; stop reading a file nobody will see.
  if (!getDocPreviewGrant(grant.id)) {
    throw new Error('Not found')
  }
}

/**
 * A workspace audio/video file read by range, pinned to the version of its first chunk.
 * Null when the host doesn't name it as media (hosts before media previews send it as text).
 */
export async function openWorkspaceDocPreviewMedia(
  grant: DocPreviewGrant,
  environmentId: string,
  params: RuntimeDocPreviewReadParams,
  request: DocPreviewMediaRequest
): Promise<DocPreviewMediaSource | null> {
  const { firstRead } = request
  const lifetime = mediaReadLifetime(request)
  const read = (offset: number, length: number): Promise<DocPreviewFileChunk> =>
    readRuntimeDocPreviewChunk(environmentId, params, offset, length, {
      media: true,
      signal: lifetime.signal,
      intent: docPreviewReadIntent(grant)
    })
  // Why: the first chunk carries size and type, so the response's first page costs no extra round trip.
  const first = await read(firstRead.offset, firstRead.length)
  // Why: the host classifies the opened target, so a media-named link to another type isn't streamed.
  if (!first.mimeType || !MEDIA_MIME_TYPES.has(first.mimeType)) {
    return null
  }
  let prefetched: { offset: number; bytes: Buffer } | null = {
    offset: firstRead.offset,
    bytes: Buffer.from(first.contentBase64, 'base64')
  }
  return {
    size: first.size,
    read: async (offset, length) => {
      assertGrantLive(grant)
      const page = prefetched
      prefetched = null
      if (page && page.offset === offset && page.bytes.length > 0) {
        return page.bytes.subarray(0, length)
      }
      const chunk = await read(offset, length)
      if (
        chunk.size !== first.size ||
        chunk.mtimeMs !== first.mtimeMs ||
        chunk.ctimeMs !== first.ctimeMs
      ) {
        throw new Error(DOC_PREVIEW_FILE_CHANGED_MESSAGE)
      }
      return Buffer.from(chunk.contentBase64, 'base64')
    },
    close: lifetime.close
  }
}

/** An audio/video file outside every workspace, read by range under the host's file grant. */
export async function openGrantedDocPreviewMedia(
  grant: DocPreviewGrant,
  address: GrantedRemoteFilePreviewAddress,
  request: DocPreviewMediaRequest
): Promise<DocPreviewMediaSource> {
  const { signal, close } = mediaReadLifetime(request)
  const { size } = await statRemotePreviewFile(address, signal)
  // Why: hosts that stat granted files can still lack their range reads; fail here, not mid-body.
  if (size > 0) {
    await assertRemoteChunkReadsSupported(address, signal)
  }
  return {
    size,
    read: async (offset, length) => {
      assertGrantLive(grant)
      return readRemotePreviewChunk(address, offset, length, signal)
    },
    close
  }
}

export type DocPreviewHtmlSource = {
  size: number
  first: Buffer
  read: (offset: number, signal: AbortSignal) => Promise<Uint8Array>
}

export type PagedDocPreviewFile =
  | { bytes: Buffer; mimeType?: string }
  | { html: DocPreviewHtmlSource }

/** A cancelled navigation stops the next read and cancels any in-flight RPC. */
export function streamDocPreviewHtml(
  grant: DocPreviewGrant,
  source: DocPreviewHtmlSource,
  requestSignal: AbortSignal,
  onFailure: () => void
): ReadableStream<Uint8Array> {
  const lifetime = new AbortController()
  const signal = AbortSignal.any([requestSignal, lifetime.signal])
  let offset = 0
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        signal.throwIfAborted()
        const bytes = offset === 0 ? source.first : await source.read(offset, signal)
        signal.throwIfAborted()
        assertGrantLive(grant)
        if (bytes.length === 0 || offset + bytes.length > source.size) {
          throw new Error(DOC_PREVIEW_FILE_CHANGED_MESSAGE)
        }
        controller.enqueue(bytes)
        offset += bytes.length
        if (offset === source.size) {
          controller.close()
        }
      } catch (error) {
        if (!signal.aborted && getDocPreviewGrant(grant.id)) {
          onFailure()
        }
        throw error
      }
    },
    cancel: () => lifetime.abort()
  })
}

/** A workspace file too large for one reply, pinned to the first chunk's version. */
export async function readRuntimeDocPreviewFileInChunks(
  grant: DocPreviewGrant,
  environmentId: string,
  params: RuntimeDocPreviewReadParams,
  signal: AbortSignal,
  streamHtml: boolean
): Promise<PagedDocPreviewFile> {
  const fetchChunk = (offset: number, signal: AbortSignal): Promise<DocPreviewFileChunk> => {
    assertGrantLive(grant)
    return readRuntimeDocPreviewChunk(environmentId, params, offset, DOC_PREVIEW_CHUNK_BYTES, {
      signal,
      streamHtml,
      intent: docPreviewReadIntent(grant)
    })
  }
  const first = await fetchChunk(0, signal)
  const read = async (offset: number, signal: AbortSignal): Promise<Buffer> => {
    const chunk = offset === 0 ? first : await fetchChunk(offset, signal)
    const bytes = Buffer.from(chunk.contentBase64, 'base64')
    if (
      bytes.length === 0 ||
      bytes.length > DOC_PREVIEW_CHUNK_BYTES ||
      offset + bytes.length > first.size ||
      chunk.size !== first.size ||
      chunk.mtimeMs !== first.mtimeMs ||
      chunk.ctimeMs !== first.ctimeMs
    ) {
      throw new Error(DOC_PREVIEW_FILE_CHANGED_MESSAGE)
    }
    return bytes
  }
  const head = await read(0, signal)
  const { size, mimeType } = first
  if (size > (mimeType ? DOC_PREVIEW_MAX_BINARY_BYTES : DOC_PREVIEW_MAX_TEXT_BYTES)) {
    if (streamHtml && !mimeType) {
      return { html: { size, first: head, read } }
    }
    throw new Error(RUNTIME_TOO_LARGE_ERROR)
  }
  const bytes = Buffer.alloc(size)
  bytes.set(head)
  let offset = head.length
  while (offset < size) {
    const chunk = await read(offset, signal)
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return { bytes, mimeType }
}

/** A granted host file too large for one reply, paged under the host's file grant. */
export async function readGrantedDocPreviewFileInChunks(
  grant: DocPreviewGrant,
  grantedFile: GrantedRemoteFilePreviewAddress,
  signal: AbortSignal,
  streamHtml: boolean
): Promise<PagedDocPreviewFile> {
  assertGrantLive(grant)
  try {
    const { size } = await statRemotePreviewFile(grantedFile, signal)
    const mimeType = docPreviewBinaryMimeType(grantedFile.absolutePath)
    if (size > (mimeType ? DOC_PREVIEW_MAX_BINARY_BYTES : DOC_PREVIEW_MAX_TEXT_BYTES)) {
      if (streamHtml && isDocPreviewHtmlPath(grantedFile.absolutePath)) {
        const read = (offset: number, signal: AbortSignal): Promise<Uint8Array> => {
          assertGrantLive(grant)
          return readRemotePreviewChunk(grantedFile, offset, MAX_FILE_RANGE_READ_BYTES, signal)
        }
        const first = Buffer.from(await read(0, signal))
        return { html: { size, first, read } }
      }
      throw new Error(RUNTIME_TOO_LARGE_ERROR)
    }
    if (size === 0) {
      throw new Error(DOC_PREVIEW_FILE_CHANGED_MESSAGE)
    }
    const range = await readRemotePreviewRange(grantedFile, 0, size, size, signal, () =>
      assertGrantLive(grant)
    )
    if (range.byteLength !== size) {
      throw new Error(DOC_PREVIEW_FILE_CHANGED_MESSAGE)
    }
    return {
      bytes: Buffer.from(range.buffer, range.byteOffset, range.byteLength),
      mimeType
    }
  } catch (error) {
    // Hosts without granted-file range reads keep the one-reply size refusal.
    if (error instanceof Error && error.message === REMOTE_PREVIEW_UPDATE_REQUIRED_MESSAGE) {
      throw new Error(RUNTIME_TOO_LARGE_ERROR)
    }
    if (
      error instanceof RemotePreviewGrantLapsedError &&
      error.message === 'terminal_file_grant_stale'
    ) {
      throw new Error(DOC_PREVIEW_FILE_CHANGED_MESSAGE)
    }
    throw error
  }
}
