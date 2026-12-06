import {
  filePreviewForPath,
  streamsPreviewByRange
} from '../../../../../shared/file-preview/file-preview-kind'
import {
  remoteFilePath,
  remoteFileRequest
} from '../../../../../shared/file-access/remote-file-locator'
import type { RemoteFilePreviewAddress } from '../../../../../shared/file-preview/remote-file-preview-address'
import type { RuntimeFileReadChunkResult } from '../../../../../shared/file-content/runtime-file-read'
import { unwrapRuntimeRpcResult } from '../../../runtime/rpc/calls/runtime-rpc-result'
import { readFileInChunks } from '../../../runtime/files/reads/runtime-paged-file-read'
import type { RuntimeFileSnapshot } from '../../../runtime/files/reads/runtime-file-range-client'
import { callEnvironmentEnvelope } from '../../runtime/client/web-runtime-calls'

const WEB_MEDIA_PREVIEW_MAX_BYTES = 100 * 1024 * 1024
const WEB_MEDIA_PREVIEW_URL_CACHE_LIMIT = 12

// Chromium rejects video/quicktime blobs even when the .mov holds H.264/AAC.
function playableWebBlobMimeType(mimeType: string): string {
  if (mimeType !== 'video/quicktime' || typeof document === 'undefined') {
    return mimeType
  }
  const probe = document.createElement('video')
  if (typeof probe.canPlayType !== 'function') {
    return mimeType
  }
  return probe.canPlayType('video/quicktime') === '' && probe.canPlayType('video/mp4') !== ''
    ? 'video/mp4'
    : mimeType
}

/** Browsers have no orca-media scheme, so audio/video stream over files.readChunk into bounded Blob URLs. */
export function createWebRuntimeFilePreviewGrant(): (args: RemoteFilePreviewAddress) => Promise<{
  content: string
  isBinary: true
  mimeType: string
  mediaUrl: string
  size?: number
} | null> {
  const mediaBlobUrls = new Map<string, string>()
  const cacheMediaBlobUrl = (key: string, url: string): string => {
    const previous = mediaBlobUrls.get(key)
    if (previous) {
      URL.revokeObjectURL(previous)
      mediaBlobUrls.delete(key)
    }
    mediaBlobUrls.set(key, url)
    while (mediaBlobUrls.size > WEB_MEDIA_PREVIEW_URL_CACHE_LIMIT) {
      const oldestKey = mediaBlobUrls.keys().next().value
      if (oldestKey === undefined) {
        break
      }
      const oldestUrl = mediaBlobUrls.get(oldestKey)
      mediaBlobUrls.delete(oldestKey)
      if (oldestUrl) {
        URL.revokeObjectURL(oldestUrl)
      }
    }
    return url
  }

  return async (args) => {
    const filePath = remoteFilePath(args)
    const preview = filePreviewForPath(filePath)
    if (!preview || !streamsPreviewByRange(preview)) {
      return null
    }
    const statReq = remoteFileRequest(args.worktree, args, 'stat')
    const chunkReq = remoteFileRequest(args.worktree, args, 'readChunk')
    const callPinned = async <TResult>(method: string, params: unknown): Promise<TResult> =>
      unwrapRuntimeRpcResult(
        await callEnvironmentEnvelope<TResult>(
          args.environmentId,
          method,
          params,
          30_000,
          args.expectedEnvironmentPairingRevision
        )
      )
    const paged = await readFileInChunks(
      {
        stat: () => callPinned<RuntimeFileSnapshot>(statReq.method, statReq.params),
        readChunk: (offset, length) =>
          callPinned<RuntimeFileReadChunkResult>(chunkReq.method, {
            ...chunkReq.params,
            offset,
            length
          })
      },
      { maxBytes: WEB_MEDIA_PREVIEW_MAX_BYTES }
    )
    if (paged.kind !== 'ok' || paged.bytes.byteLength === 0) {
      return null
    }
    const blobType = playableWebBlobMimeType(preview.mimeType)
    const mediaUrl = cacheMediaBlobUrl(
      `${args.environmentId}\0${args.worktree}\0${filePath}`,
      URL.createObjectURL(new Blob([paged.bytes], { type: blobType }))
    )
    return {
      content: '',
      isBinary: true,
      mimeType: preview.mimeType,
      mediaUrl,
      size: paged.bytes.byteLength
    }
  }
}
