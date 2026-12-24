import { randomUUID } from 'node:crypto'
import { filePreviewForPath, isDocumentPreview } from '../../shared/file-preview/file-preview-kind'
import {
  openLocalRegularFile,
  readFileHandleBytes
} from '../filesystem/local-file-io/local-regular-file-read'
import { resolveLocalFileRequestPath } from '../ipc/filesystem/access/local-file-access-resolution'
import { guardWslUncPathAccess } from '../wsl/filesystem/wsl-unc-access-gate'
import {
  BackendRuntimeMediaPreviewParamsSchema,
  type BackendRuntimeMediaPreviewResult
} from './backend-media-preview-reader'
import { previewSenderAbortSignal } from './media-preview-protocol'
import {
  grants,
  remotePreviewReader,
  remotePreviewVersion,
  revokeGrant,
  type LocalPreviewTarget,
  type PreviewGrant,
  type RemotePreviewReader
} from './preview-grant-registry'
import {
  assertLocalPreviewRasterHeader,
  assertRemotePreviewRasterHeader
} from './preview-raster-header-check'
import {
  RemotePreviewPairingChangedError,
  readRemotePreviewChunk
} from './remote-file-preview-reader'

type ActiveResponse = {
  token: string
  grant: PreviewGrant
  version: string
  filePath?: string
  read?: RemotePreviewReader
  dispose: () => void
}

const activeResponses = new Map<string, ActiveResponse>()
export const getActiveBackendMediaPreviewResponseCount = (): number => activeResponses.size

function dropResponse(id: string | undefined): void {
  const entry = id ? activeResponses.get(id) : undefined
  if (entry && id) {
    activeResponses.delete(id)
    entry.dispose()
  }
}

function trackResponse(
  token: string,
  grant: PreviewGrant,
  version: string,
  extra: Pick<ActiveResponse, 'filePath' | 'read'>,
  signal: AbortSignal,
  connSignal?: AbortSignal
): string | null {
  const senderSignal = previewSenderAbortSignal(grant.senderId)
  if (signal.aborted || connSignal?.aborted) {
    throw new Error('Media request cancelled')
  }
  if (grants.get(token) !== grant || senderSignal?.aborted) {
    return null
  }
  const id = randomUUID()
  const signals = [senderSignal, connSignal].filter((s): s is AbortSignal => s !== undefined)
  const onAbort = (): void => dropResponse(id)
  signals.forEach((s) => s.addEventListener('abort', onAbort, { once: true }))
  const dispose = (): void => signals.forEach((s) => s.removeEventListener('abort', onAbort))
  activeResponses.set(id, { token, grant, version, ...extra, dispose })
  return id
}

function openAuthorizedLocal(grant: PreviewGrant, target: LocalPreviewTarget) {
  return guardWslUncPathAccess(target.filePath, async () => {
    const filePath = await resolveLocalFileRequestPath(target.filePath, target.access, grant.store)
    if (
      isDocumentPreview(grant.preview) &&
      filePreviewForPath(filePath)?.mimeType !== grant.mimeType
    ) {
      throw new Error('Preview is no longer available')
    }
    return { ...(await openLocalRegularFile(filePath)), filePath }
  })
}

const ok = (
  m: string,
  sz: number,
  b: Uint8Array,
  id?: string
): BackendRuntimeMediaPreviewResult => ({
  status: 'ok',
  mimeType: m,
  size: sz,
  ...(id ? { responseId: id } : {}),
  bytes: b
})

/** Serves `orca-media://` ranges for backend-held grants; authorizes once per response and verifies the backend-recorded version on later ranges. */
export async function readBackendMediaPreviewRange(
  params: unknown,
  signal: AbortSignal,
  connectionSignal?: AbortSignal
): Promise<BackendRuntimeMediaPreviewResult> {
  const parsed = BackendRuntimeMediaPreviewParamsSchema.parse(params)
  if (parsed.action === 'close') {
    dropResponse(parsed.responseId)
    return { status: 'closed' }
  }
  if (signal.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error('Media request cancelled')
  }
  const activeId = parsed.action === 'read' ? parsed.responseId : undefined
  const active = activeId ? activeResponses.get(activeId) : undefined
  const token = parsed.action === 'open' ? parsed.token : active?.token
  const grant = parsed.action === 'open' ? grants.get(parsed.token) : active?.grant
  if (!token || !grant) {
    return { status: 'not-found' }
  }
  const { offset, length } = parsed
  const singleShot = parsed.action === 'open' && parsed.singleShot === true
  const { target, mimeType } = grant
  const needsId = (size: number, got: number): boolean =>
    !active && !singleShot && size > 0 && (length === 0 || offset + got < size)

  if ('remote' in target) {
    try {
      const served = await remotePreviewVersion(grant)
      const { snapshot } = served
      const version = `${snapshot.size}:${snapshot.mtime}:${snapshot.ctime ?? ''}`
      if (active && version !== active.version) {
        dropResponse(activeId)
        return { status: 'changed' }
      }
      const read = active?.read ?? remotePreviewReader(grant, served)
      if (!active) {
        await read((r) => assertRemotePreviewRasterHeader(grant.preview, r, snapshot.size, signal))
      }
      const toRead =
        length > 0 && offset < snapshot.size ? Math.min(length, snapshot.size - offset) : 0
      const bytes =
        toRead > 0
          ? await read((r) => readRemotePreviewChunk(r, offset, toRead, signal))
          : new Uint8Array(0)
      if (active && offset + bytes.byteLength >= snapshot.size) {
        dropResponse(activeId)
      }
      const responseId = needsId(snapshot.size, bytes.byteLength)
        ? trackResponse(token, grant, version, { read }, signal, connectionSignal)
        : undefined
      return responseId === null
        ? { status: 'not-found' }
        : ok(mimeType, snapshot.size, bytes, responseId)
    } catch (error) {
      dropResponse(activeId)
      if (error instanceof RemotePreviewPairingChangedError) {
        revokeGrant(token)
        for (const [id, r] of Array.from(activeResponses.entries())) {
          if (r.token === token) {
            dropResponse(id)
          }
        }
        return { status: 'pairing-changed' }
      }
      return {
        status:
          error instanceof Error && error.message.includes('file changed')
            ? 'changed'
            : 'upstream-error'
      }
    }
  }
  if (target.connectionId) {
    return { status: 'not-found' }
  }
  try {
    const { handle, stats, filePath } = active?.filePath
      ? {
          ...(await guardWslUncPathAccess(target.filePath, () =>
            openLocalRegularFile(active.filePath!)
          )),
          filePath: active.filePath
        }
      : await openAuthorizedLocal(grant, target)
    try {
      const big = await handle.stat({ bigint: true })
      const version = `${big.dev}:${big.ino}:${big.size}:${big.mtimeNs}:${big.ctimeNs}`
      if (active && version !== active.version) {
        dropResponse(activeId)
        return { status: 'changed' }
      }
      if (!active) {
        await assertLocalPreviewRasterHeader(grant.preview, handle, stats.size)
      }
      const toRead = length > 0 && offset < stats.size ? Math.min(length, stats.size - offset) : 0
      const chunk = toRead > 0 ? await readFileHandleBytes(handle, offset, toRead) : null
      if (toRead > 0 && (!chunk || chunk.byteLength === 0)) {
        dropResponse(activeId)
        return { status: 'changed' }
      }
      const bytes = chunk
        ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
        : new Uint8Array(0)
      if (active && offset + bytes.byteLength >= stats.size) {
        dropResponse(activeId)
      }
      const responseId = needsId(stats.size, bytes.byteLength)
        ? trackResponse(token, grant, version, { filePath }, signal, connectionSignal)
        : undefined
      return responseId === null
        ? { status: 'not-found' }
        : ok(mimeType, stats.size, bytes, responseId)
    } finally {
      await handle.close()
    }
  } catch {
    dropResponse(activeId)
    return { status: 'not-found' }
  }
}
