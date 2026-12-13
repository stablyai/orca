// Reads of a host file outside every workspace, under the host's file grant.
import {
  DOC_PREVIEW_FILE_CHANGED_MESSAGE,
  DOC_PREVIEW_MAX_BINARY_BYTES,
  DOC_PREVIEW_MAX_TEXT_BYTES,
  docPreviewBinaryMimeType,
  isDocPreviewHtmlPath
} from '../../../shared/document-preview/doc-preview-file-access'
import { MAX_FILE_RANGE_READ_BYTES } from '../../../shared/file-content/file-range-read'
import {
  REMOTE_PREVIEW_UPDATE_REQUIRED_MESSAGE,
  RemotePreviewGrantLapsedError,
  assertRemoteChunkReadsSupported,
  readRemotePreviewChunk,
  readRemotePreviewRange,
  statRemotePreviewFile,
  type GrantedRemoteFilePreviewAddress
} from '../../media/remote-file-preview-reader'
import type { DocPreviewGrant } from './doc-preview-grant-registry'
import { docPreviewReadIntent } from './doc-preview-read-intent'
import {
  RUNTIME_TOO_LARGE_ERROR,
  assertGrantLive,
  mediaReadLifetime,
  type DocPreviewMediaRequest,
  type DocPreviewMediaSource,
  type PagedDocPreviewFile
} from './doc-preview-ranged-read'

/** An audio/video file outside every workspace, read by range under the host's file grant. */
export async function openGrantedDocPreviewMedia(
  grant: DocPreviewGrant,
  address: GrantedRemoteFilePreviewAddress,
  request: DocPreviewMediaRequest
): Promise<DocPreviewMediaSource> {
  const { signal, close } = mediaReadLifetime(request)
  const intent = docPreviewReadIntent(grant)
  const { size } = await statRemotePreviewFile(address, signal, intent)
  // Why: hosts that stat granted files can still lack their range reads; fail here, not mid-body.
  if (size > 0) {
    await assertRemoteChunkReadsSupported(address, signal, intent)
  }
  return {
    size,
    read: async (offset, length) => {
      assertGrantLive(grant)
      return readRemotePreviewChunk(address, offset, length, signal, intent)
    },
    close
  }
}

/** A granted host file too large for one reply, paged under the host's file grant. */
export async function readGrantedDocPreviewFileInChunks(
  grant: DocPreviewGrant,
  grantedFile: GrantedRemoteFilePreviewAddress,
  signal: AbortSignal,
  streamHtml: boolean
): Promise<PagedDocPreviewFile> {
  assertGrantLive(grant)
  const intent = docPreviewReadIntent(grant)
  try {
    const { size } = await statRemotePreviewFile(grantedFile, signal, intent)
    const mimeType = docPreviewBinaryMimeType(grantedFile.absolutePath)
    if (size > (mimeType ? DOC_PREVIEW_MAX_BINARY_BYTES : DOC_PREVIEW_MAX_TEXT_BYTES)) {
      if (streamHtml && isDocPreviewHtmlPath(grantedFile.absolutePath)) {
        const read = (offset: number, signal: AbortSignal): Promise<Uint8Array> => {
          assertGrantLive(grant)
          return readRemotePreviewChunk(
            grantedFile,
            offset,
            MAX_FILE_RANGE_READ_BYTES,
            signal,
            intent
          )
        }
        const first = Buffer.from(await read(0, signal))
        return { html: { size, first, read } }
      }
      throw new Error(RUNTIME_TOO_LARGE_ERROR)
    }
    if (size === 0) {
      throw new Error(DOC_PREVIEW_FILE_CHANGED_MESSAGE)
    }
    const range = await readRemotePreviewRange(
      grantedFile,
      0,
      size,
      size,
      signal,
      () => assertGrantLive(grant),
      intent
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
