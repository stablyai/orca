import {
  PREVIEW_RANGE_READ_MAX_BYTES,
  PREVIEW_RANGE_VERSION_CHANGED_MESSAGE
} from '../../shared/file-preview/preview-range-read-limit'
import { isDocumentPreview } from '../../shared/file-preview/file-preview-kind'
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
  readRemotePreviewRange,
  statRemotePreviewFile,
  type RemotePreviewFileSnapshot
} from './remote-file-preview-reader'

/** Bytes and the file version they came from; pass it back to keep later ranges on that version. */
export type PreviewRange = { bytes: Uint8Array; version: string }
export type PreviewRangeRequest = {
  url: unknown
  offset: number
  length: number
  version?: unknown
}

function remoteVersionKey({ size, mtime, ctime }: RemotePreviewFileSnapshot): string {
  return `${size}:${mtime}:${ctime ?? ''}`
}

function assertPinnedVersion(version: string, expected: unknown): string {
  if (expected !== undefined && version !== expected) {
    throw new Error(PREVIEW_RANGE_VERSION_CHANGED_MESSAGE)
  }
  return version
}

/**
 * A document grant's bytes for the renderer that minted it, keeping orca-media free of fetch/CORS.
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
  if (!found || !isDocumentPreview(found.grant.preview)) {
    throw new Error('Preview is no longer available')
  }
  const { token, grant } = found
  if ('remote' in grant.target) {
    // A closed window stops its remote chunk reads instead of draining them.
    const lifetime = abortWhenRendererGone(sender)
    try {
      const version = await remotePreviewVersion(grant)
      const pinned = assertPinnedVersion(remoteVersionKey(version.snapshot), expectedVersion)
      const read = remotePreviewReader(grant, version)
      const bytes = await read((remote) =>
        readRemotePreviewRange(remote, offset, length, version.snapshot.size, lifetime.signal)
      )
      // Why: the version above may be a reused stat and chunked reads can tear; a later stat proves the bytes.
      const after = await read((remote) => statRemotePreviewFile(remote, lifetime.signal))
      assertPinnedVersion(remoteVersionKey(after), pinned)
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
    // Why: the version was stat'd at open; a write or truncate during the read must not pass as it.
    const after = await handle.stat()
    assertPinnedVersion(
      `${after.dev}:${after.ino}:${after.size}:${after.mtimeMs}:${after.ctimeMs}`,
      version
    )
    return { bytes: new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead), version }
  } finally {
    await handle.close()
  }
}
