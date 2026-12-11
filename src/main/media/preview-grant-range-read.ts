import { PREVIEW_RANGE_READ_MAX_BYTES } from '../../shared/file-preview/preview-range-read-limit'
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

/** Bytes and the file version they came from; pass it back to keep later ranges on that version. */
export type PreviewRange = { bytes: Uint8Array; version: string }
export type PreviewRangeRequest = {
  url: unknown
  offset: number
  length: number
  version?: unknown
}

function assertPinnedVersion(version: string, expected: unknown): string {
  if (expected !== undefined && version !== expected) {
    throw new Error('The file changed while it was being read.')
  }
  return version
}

/**
 * A PDF or image grant's bytes for the renderer that minted it. pdf.js reads ranges here instead of over
 * fetch, so orca-media needs no fetch or CORS privileges and no other page or frame can read them.
 */
export async function readPreviewGrantRange(
  sender: PreviewSender,
  { url, offset, length, version: expectedVersion }: PreviewRangeRequest
): Promise<PreviewRange> {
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
  const found = previewGrantForSender(String(url), sender.id)
  // Images too, so Download saves the original file instead of a re-encoded PNG.
  if (!found || (found.grant.preview.kind !== 'pdf' && found.grant.preview.kind !== 'image')) {
    throw new Error('Preview is no longer available')
  }
  const { token, grant } = found
  if ('remote' in grant.target) {
    // A closed window stops its remote chunk reads instead of draining them.
    const lifetime = abortWhenRendererGone(sender)
    try {
      const version = await remotePreviewVersion(grant)
      const { size, mtime, ctime } = version.snapshot
      const pinned = assertPinnedVersion(`${size}:${mtime}:${ctime ?? ''}`, expectedVersion)
      const read = remotePreviewReader(grant, version)
      const bytes = await read((remote) =>
        readRemotePreviewRange(remote, offset, length, size, lifetime.signal)
      )
      return { bytes, version: pinned }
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
    const version = assertPinnedVersion(
      `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}`,
      expectedVersion
    )
    const buffer = Buffer.alloc(Math.max(0, Math.min(length, stats.size - offset)))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset)
    return { bytes: new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead), version }
  } finally {
    await handle.close()
  }
}
