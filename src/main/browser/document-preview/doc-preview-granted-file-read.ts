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
  type GrantedRemoteFilePreviewAddress,
  type RemotePreviewFileSnapshot
} from '../../media/remote-file-preview-reader'
import type { DocPreviewGrant } from './doc-preview-grant-registry'
import type { DocPreviewReadIntent } from './doc-preview-read-intent'
import {
  RUNTIME_TOO_LARGE_ERROR,
  assertGrantLive,
  mediaReadLifetime,
  type DocPreviewMediaRequest,
  type DocPreviewMediaSource,
  type PagedDocPreviewFile
} from './doc-preview-ranged-read'

function sameRemoteSnapshot(
  first: RemotePreviewFileSnapshot,
  next: RemotePreviewFileSnapshot
): boolean {
  return next.size === first.size && next.mtime === first.mtime && next.ctime === first.ctime
}

/** The host's chunk reply has no mtime, so each read is kept only while the file is still the first stat. */
async function assertGrantedPreviewUnchanged(
  grant: DocPreviewGrant,
  address: GrantedRemoteFilePreviewAddress,
  signal: AbortSignal,
  intent: DocPreviewReadIntent,
  first: RemotePreviewFileSnapshot
): Promise<void> {
  assertGrantLive(grant)
  const now = await statRemotePreviewFile(address, signal, intent)
  assertGrantLive(grant)
  if (!sameRemoteSnapshot(first, now)) {
    throw new Error(DOC_PREVIEW_FILE_CHANGED_MESSAGE)
  }
}

async function readPinnedGrantedChunk(
  grant: DocPreviewGrant,
  address: GrantedRemoteFilePreviewAddress,
  offset: number,
  length: number,
  signal: AbortSignal,
  intent: DocPreviewReadIntent,
  first: RemotePreviewFileSnapshot
): Promise<Uint8Array> {
  const bytes = await readRemotePreviewChunk(address, offset, length, signal, intent)
  await assertGrantedPreviewUnchanged(grant, address, signal, intent, first)
  return bytes
}

/** An audio/video file outside every workspace, read by range under the host's file grant. */
export async function openGrantedDocPreviewMedia(
  grant: DocPreviewGrant,
  address: GrantedRemoteFilePreviewAddress,
  request: DocPreviewMediaRequest,
  intent: DocPreviewReadIntent
): Promise<DocPreviewMediaSource> {
  const { signal, close } = mediaReadLifetime(request)
  assertGrantLive(grant)
  const first = await statRemotePreviewFile(address, signal, intent)
  assertGrantLive(grant)
  // Why: hosts that stat granted files can still lack their range reads; fail here, not mid-body.
  if (first.size > 0) {
    await assertRemoteChunkReadsSupported(address, signal, intent)
    assertGrantLive(grant)
  }
  return {
    size: first.size,
    read: async (offset, length) => {
      assertGrantLive(grant)
      return readPinnedGrantedChunk(grant, address, offset, length, signal, intent, first)
    },
    close
  }
}

/** A granted host file too large for one reply, paged under the host's file grant. */
export async function readGrantedDocPreviewFileInChunks(
  grant: DocPreviewGrant,
  grantedFile: GrantedRemoteFilePreviewAddress,
  signal: AbortSignal,
  streamHtml: boolean,
  intent: DocPreviewReadIntent
): Promise<PagedDocPreviewFile> {
  assertGrantLive(grant)
  try {
    const pinned = await statRemotePreviewFile(grantedFile, signal, intent)
    assertGrantLive(grant)
    const mimeType = docPreviewBinaryMimeType(grantedFile.absolutePath)
    if (pinned.size > (mimeType ? DOC_PREVIEW_MAX_BINARY_BYTES : DOC_PREVIEW_MAX_TEXT_BYTES)) {
      if (streamHtml && isDocPreviewHtmlPath(grantedFile.absolutePath)) {
        const read = async (offset: number, readSignal: AbortSignal): Promise<Uint8Array> => {
          assertGrantLive(grant)
          return readPinnedGrantedChunk(
            grant,
            grantedFile,
            offset,
            MAX_FILE_RANGE_READ_BYTES,
            readSignal,
            intent,
            pinned
          )
        }
        const first = Buffer.from(await read(0, signal))
        return { html: { size: pinned.size, first, read } }
      }
      throw new Error(RUNTIME_TOO_LARGE_ERROR)
    }
    if (pinned.size === 0) {
      throw new Error(DOC_PREVIEW_FILE_CHANGED_MESSAGE)
    }
    const range = await readRemotePreviewRange(
      grantedFile,
      0,
      pinned.size,
      pinned.size,
      signal,
      () => assertGrantLive(grant),
      intent,
      () => assertGrantedPreviewUnchanged(grant, grantedFile, signal, intent, pinned)
    )
    if (range.byteLength !== pinned.size) {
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
