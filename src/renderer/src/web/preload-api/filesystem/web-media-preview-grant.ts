import {
  filePreviewForPath,
  streamsPreviewByRange
} from '../../../../../shared/file-preview/file-preview-kind'
import { playableBrowserMediaMimeType } from '../../../../../shared/file-preview/media-mime-types'
import {
  remoteFilePath,
  remoteFileRequest
} from '../../../../../shared/file-access/remote-file-locator'
import type { RemoteFilePreviewAddress } from '../../../../../shared/file-preview/remote-file-preview-address'
import { RUNTIME_MEDIA_STREAM_PATH } from '#shared/file-preview/runtime-media-stream'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
import {
  RuntimeRpcCallError,
  unwrapRuntimeRpcResult
} from '../../../runtime/rpc/calls/runtime-rpc-result'
import {
  readFileInChunks,
  remoteFileTooLargeError
} from '../../../runtime/files/reads/runtime-paged-file-read'
import { callEnvironmentEnvelope } from '../../runtime/client/web-runtime-calls'
import { resolveEnvironment } from '@/web/runtime/client/web-runtime-session'
import { getPreferredWebRuntimeConnection } from '@/web/pairing/web-runtime-environment'

const WEB_MEDIA_PREVIEW_MAX_BYTES = 100 * 1024 * 1024
const WEB_MEDIA_PREVIEW_URL_CACHE_LIMIT = 12

/**
 * Where this page may reach the runtime's media streams. Only its own origin: another one cannot carry
 * a proxy's sign-in, and plain HTTP would expose bytes the encrypted socket protects.
 */
function mediaStreamBase(environmentId: string): string | null {
  const { origin, protocol, hostname } = window.location
  const loopbackHttp =
    protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname)
  if (protocol !== 'https:' && !loopbackHttp) {
    return null
  }
  const { endpoint } = getPreferredWebRuntimeConnection(resolveEnvironment(environmentId))
  const mount = new URL(endpoint).pathname.replace(/\/+$/, '')
  return `${origin}${mount}${RUNTIME_MEDIA_STREAM_PATH}`
}

/** A proxy that forwards only the socket may answer any path with its own page, so check the type. */
async function servesMedia(url: string): Promise<boolean> {
  const reply = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(8000) }).catch(
    () => null
  )
  return reply?.ok === true && /^(audio|video)\//.test(reply.headers.get('content-type') ?? '')
}

/** Browsers have no orca-media scheme, so audio/video play over HTTP ranges, or from a bounded Blob URL where they cannot. */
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
    const callPinned = async <Method extends TypedReplyMethod>(
      method: Method,
      params: unknown
    ): Promise<RpcResultByMethod[Method]> =>
      unwrapRuntimeRpcResult(
        await callEnvironmentEnvelope<RpcResultByMethod[Method]>(
          args.environmentId,
          method,
          params,
          30_000,
          args.expectedEnvironmentPairingRevision
        )
      )
    // Terminal grants end with the socket. Finish downloading while the grant is live.
    const streamBase = args.grantId === undefined ? mediaStreamBase(args.environmentId) : null
    if (streamBase) {
      try {
        const stream = await callPinned('files.openMediaStream', statReq.params)
        const mediaUrl = `${streamBase}${stream.token}`
        if (await servesMedia(mediaUrl)) {
          return {
            content: '',
            isBinary: true,
            mimeType: preview.mimeType,
            mediaUrl,
            size: stream.size
          }
        }
      } catch (error) {
        // An older or stricter host refuses the method; its chunk reads still answer.
        if (!(error instanceof RuntimeRpcCallError)) {
          throw error
        }
      }
    }
    const paged = await readFileInChunks(
      {
        stat: () => callPinned(statReq.method, statReq.params),
        readChunk: (offset, length) =>
          callPinned(chunkReq.method, {
            ...chunkReq.params,
            offset,
            length
          })
      },
      { maxBytes: WEB_MEDIA_PREVIEW_MAX_BYTES }
    )
    if (paged.kind === 'too_large') {
      // Null would reach the editor as an unknown binary, which hides the reason.
      throw remoteFileTooLargeError(paged.size)
    }
    if (paged.kind !== 'ok' || paged.bytes.byteLength === 0) {
      return null
    }
    const blobType = playableBrowserMediaMimeType(preview.mimeType)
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
