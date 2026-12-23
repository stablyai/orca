import { readFileHandleBytes } from '../filesystem/local-file-io/local-regular-file-read'
import {
  BackendRuntimeMediaPreviewParamsSchema,
  type BackendRuntimeMediaPreviewResult
} from './backend-media-preview-reader'
import { openLocalPreviewGrantFile } from './local-preview-grant-file'
import {
  grants,
  remotePreviewReader,
  remotePreviewVersion,
  revokeGrant
} from './preview-grant-registry'
import {
  assertLocalPreviewRasterHeader,
  assertRemotePreviewRasterHeader
} from './preview-raster-header-check'
import {
  RemotePreviewPairingChangedError,
  readRemotePreviewChunk
} from './remote-file-preview-reader'

/** Serves one version-checked byte range for a backend-held `orca-media://` grant; re-checks authorization on every call. */
export async function readBackendMediaPreviewRange(
  params: unknown,
  signal: AbortSignal
): Promise<BackendRuntimeMediaPreviewResult> {
  const { token, offset, length, expectedVersion } =
    BackendRuntimeMediaPreviewParamsSchema.parse(params)
  if (signal.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error('Media request cancelled')
  }
  const grant = grants.get(token)
  if (!grant) {
    return { status: 'not-found' }
  }
  const { target, store, mimeType } = grant
  if ('remote' in target) {
    try {
      const served = await remotePreviewVersion(grant)
      const { snapshot } = served
      const version = `${snapshot.size}:${snapshot.mtime}:${snapshot.ctime ?? ''}`
      if (expectedVersion !== undefined && expectedVersion !== version) {
        return { status: 'changed' }
      }
      const read = remotePreviewReader(grant, served)
      if (expectedVersion === undefined) {
        await read((remote) =>
          assertRemotePreviewRasterHeader(grant.preview, remote, snapshot.size, signal)
        )
      }
      const toRead =
        length > 0 && offset < snapshot.size ? Math.min(length, snapshot.size - offset) : 0
      const bytes =
        toRead > 0
          ? await read((remote) => readRemotePreviewChunk(remote, offset, toRead, signal))
          : new Uint8Array(0)
      return { status: 'ok', mimeType, size: snapshot.size, version, bytes }
    } catch (error) {
      if (error instanceof RemotePreviewPairingChangedError) {
        revokeGrant(token)
        return { status: 'pairing-changed' }
      }
      if (error instanceof Error && error.message.includes('file changed')) {
        return { status: 'changed' }
      }
      return { status: 'upstream-error' }
    }
  }
  if (target.connectionId) {
    return { status: 'not-found' }
  }
  try {
    const { handle, stats } = await openLocalPreviewGrantFile(grant, target, store)
    try {
      const big = await handle.stat({ bigint: true })
      const version = `${big.dev}:${big.ino}:${big.size}:${big.mtimeNs}:${big.ctimeNs}`
      if (expectedVersion !== undefined && expectedVersion !== version) {
        return { status: 'changed' }
      }
      if (expectedVersion === undefined) {
        await assertLocalPreviewRasterHeader(grant.preview, handle, stats.size)
      }
      const toRead = length > 0 && offset < stats.size ? Math.min(length, stats.size - offset) : 0
      if (toRead === 0) {
        return { status: 'ok', mimeType, size: stats.size, version, bytes: new Uint8Array(0) }
      }
      const chunk = await readFileHandleBytes(handle, offset, toRead)
      if (chunk.byteLength === 0) {
        return { status: 'changed' }
      }
      return {
        status: 'ok',
        mimeType,
        size: stats.size,
        version,
        bytes: new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
      }
    } finally {
      await handle.close()
    }
  } catch {
    return { status: 'not-found' }
  }
}
