import { openLocalPreviewGrantFile } from './local-preview-grant-file'
import {
  previewGrantForSender,
  remotePreviewReader,
  remotePreviewVersion,
  revokeGrant,
  type PreviewSender
} from './preview-grant-registry'
import { abortWhenRendererGone } from '../ipc/renderer-requests/renderer-lifetime-abort'
import {
  RemotePreviewPairingChangedError,
  readRemotePreviewRange
} from './remote-file-preview-reader'
import {
  assertLocalPreviewRasterHeader,
  assertRemotePreviewRasterHeader
} from './preview-raster-header-check'
import { isDocumentPreview } from '../../shared/file-preview/file-preview-kind'
import { PREVIEW_RANGE_READ_MAX_BYTES } from '../../shared/file-preview/media-preview-scheme'

/**
 * A PDF or image grant's bytes for the renderer that minted it. pdf.js reads ranges and image
 * copies read the file here instead of over fetch, so orca-media needs no fetch or CORS privileges
 * and no other page or frame can read them.
 */
export async function readPreviewGrantRange(
  sender: PreviewSender,
  url: string,
  offset: number,
  length: number
): Promise<Uint8Array> {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(length) ||
    length < 0 ||
    length > PREVIEW_RANGE_READ_MAX_BYTES
  ) {
    throw new Error('Invalid preview range')
  }
  // Per window: its iframes share the id, but only its main frame has the preload API.
  const found = previewGrantForSender(url, sender.id)
  if (!found || !isDocumentPreview(found.grant.preview)) {
    throw new Error('Preview is no longer available')
  }
  const { token, grant } = found
  if ('remote' in grant.target) {
    // A closed window stops its remote chunk reads instead of draining them.
    const lifetime = abortWhenRendererGone(sender)
    try {
      const version = await remotePreviewVersion(grant)
      const read = remotePreviewReader(grant, version)
      return await read(async (remote) => {
        // The file can change after mint; check raster limits before bytes reach the decoder.
        await assertRemotePreviewRasterHeader(
          grant.preview,
          remote,
          version.snapshot.size,
          lifetime.signal
        )
        return readRemotePreviewRange(
          remote,
          offset,
          length,
          version.snapshot.size,
          lifetime.signal
        )
      })
    } catch (error) {
      if (error instanceof RemotePreviewPairingChangedError) {
        revokeGrant(token)
      }
      throw error
    } finally {
      lifetime.dispose()
    }
  }
  if (grant.target.connectionId) {
    throw new Error('Preview is no longer available')
  }
  const { handle, stats } = await openLocalPreviewGrantFile(grant, grant.target, grant.store)
  try {
    // The file can change after mint; check raster limits before bytes reach the decoder.
    await assertLocalPreviewRasterHeader(grant.preview, handle, stats.size)
    const targetLength = Math.max(0, Math.min(length, stats.size - offset))
    const buffer = Buffer.alloc(targetLength)
    let totalRead = 0
    while (totalRead < targetLength) {
      const { bytesRead } = await handle.read(
        buffer,
        totalRead,
        targetLength - totalRead,
        offset + totalRead
      )
      if (bytesRead === 0) {
        break
      }
      totalRead += bytesRead
    }
    return new Uint8Array(buffer.buffer, buffer.byteOffset, totalRead)
  } finally {
    await handle.close()
  }
}
