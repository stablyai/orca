import {
  PREVIEW_RANGE_READ_MAX_BYTES,
  PREVIEW_RANGE_VERSION_CHANGED_MESSAGE
} from '#shared/file-preview/preview-range-read-limit'
import { isDocumentPreview } from '#shared/file-preview/file-preview-kind'
import { openLocalPreviewGrantFile } from './local-preview-grant-file'
import { readFileHandleBytes } from '../filesystem/local-file-io/local-regular-file-read'
import {
  clearMintedPreviewRevision,
  localPreviewVersionKey,
  previewGrantForSender,
  remotePreviewReader,
  remotePreviewVersion,
  remotePreviewVersionKey,
  revokeGrant,
  type PreviewSender
} from './preview-grant-registry'
import { abortWhenRendererGone } from '../ipc/renderer-requests/renderer-lifetime-abort'
import {
  RemotePreviewPairingChangedError,
  readRemotePreviewRange,
  statRemotePreviewFile
} from './remote-file-preview-reader'

/** Bytes and the file version they came from; pass it back to keep later ranges on that version. */
export type PreviewRange = { bytes: Uint8Array; version: string }
export type PreviewRangeRequest = {
  url: unknown
  offset: number
  length: number
  version?: unknown
  /** Proves this range's bytes are of the returned version; a save passes it so its ranges can't tear. */
  pin?: unknown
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
  { url, offset, length, version, pin }: PreviewRangeRequest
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
  const { token, grant, revision } = found
  const expectedRevision = revision ?? grant.minted?.revision
  // Only a caller that keeps a version pays for proving it; PDF ranges stay as they were.
  const proves = version !== undefined || pin === true
  if ('remote' in grant.target) {
    // A closed window stops its remote chunk reads instead of draining them.
    const lifetime = abortWhenRendererGone(sender)
    try {
      // A save's first range pins a fresh stat: a reused one may predate a replace done just before it.
      const current = await remotePreviewVersion(grant, pin === true && version === undefined)
      const pinned = assertPinnedVersion(remotePreviewVersionKey(current.snapshot), version)
      const read = remotePreviewReader(grant, current)
      const bytes = await read((remote) =>
        readRemotePreviewRange(remote, offset, length, current.snapshot.size, lifetime.signal)
      )
      if (proves) {
        // Why: the version above may be a reused stat and chunked reads can tear; a later stat proves the bytes.
        const after = await read((remote) => statRemotePreviewFile(remote, lifetime.signal))
        assertPinnedVersion(remotePreviewVersionKey(after), pinned)
      }
      return { bytes, version: pinned }
    } catch (error) {
      if (error instanceof RemotePreviewPairingChangedError) {
        revokeGrant(token)
      } else if (!lifetime.signal.aborted) {
        clearMintedPreviewRevision(grant, expectedRevision)
      }
      throw error
    } finally {
      lifetime.dispose()
    }
  }
  if (grant.target.connectionId) {
    throw new Error('Preview is no longer available')
  }
  try {
    const { handle, stats } = await openLocalPreviewGrantFile(grant, grant.target, grant.store)
    try {
      const pinned = assertPinnedVersion(localPreviewVersionKey(stats), version)
      // Filled past short reads: callers take a range shorter than asked for as the file's end.
      const bytes = await readFileHandleBytes(
        handle,
        offset,
        Math.max(0, Math.min(length, stats.size - offset))
      )
      if (proves) {
        // Why: the version was stat'd at open; a write or truncate during the read must not pass as it.
        assertPinnedVersion(localPreviewVersionKey(await handle.stat()), pinned)
      }
      return {
        bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
        version: pinned
      }
    } finally {
      await handle.close()
    }
  } catch (error) {
    clearMintedPreviewRevision(grant, expectedRevision)
    throw error
  }
}
