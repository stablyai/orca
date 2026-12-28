import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { RUNTIME_MEDIA_STREAM_PATH } from '#shared/file-preview/runtime-media-stream'
import { createMediaRangeResponse } from '../../../../media/media-range-response'
import { runtimeMediaStreams, type RuntimeMediaStreams } from '../../../files/runtime-media-streams'
import { classifyNetworkSource } from './source-admission/network-source-class'

/** Serves opened media URLs and leaves every other request to `next`. */
export function withMediaStreams(
  next: RequestListener,
  streams: RuntimeMediaStreams = runtimeMediaStreams
): RequestListener {
  return (request, response) => {
    const path = request.url?.split('?', 1)[0] ?? ''
    if (!path.startsWith(RUNTIME_MEDIA_STREAM_PATH)) {
      next(request, response)
      return
    }
    void serveMediaStream(
      path.slice(RUNTIME_MEDIA_STREAM_PATH.length),
      streams,
      request,
      response
    ).catch(() => endWithStatus(response, 404))
  }
}

async function serveMediaStream(
  token: string,
  streams: RuntimeMediaStreams,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('Allow', 'GET, HEAD')
    endWithStatus(response, 405)
    return
  }
  // This listener speaks plain HTTP. A TLS proxy must connect over loopback.
  if (
    classifyNetworkSource(request.socket.remoteAddress) !== 'loopback' ||
    request.headers['sec-fetch-site'] === 'cross-site'
  ) {
    endWithStatus(response, 403)
    return
  }
  const abort = new AbortController()
  // Why: every seek drops the previous request, whose file reads must stop with it.
  response.once('close', () => abort.abort())
  const stream = await streams.resolve(token)
  if (!stream) {
    endWithStatus(response, 404)
    return
  }
  const media = await createMediaRangeResponse(
    new Request('http://runtime.invalid/', {
      method: request.method,
      headers: request.headers.range ? { range: request.headers.range } : {},
      signal: abort.signal
    }),
    stream.mimeType,
    { size: stream.size, read: stream.read, close: async () => {} }
  )
  if (response.destroyed) {
    await media.body?.cancel()
    return
  }
  response.writeHead(media.status, {
    ...Object.fromEntries(media.headers),
    'cross-origin-resource-policy': 'same-origin',
    'x-content-type-options': 'nosniff'
  })
  if (!media.body) {
    response.end()
    return
  }
  // A closed player or a file changed mid-read ends the response early; the player asks again.
  await pipeline(Readable.from(media.body), response).catch(() => response.destroy())
}

function endWithStatus(response: ServerResponse, statusCode: number): void {
  if (response.headersSent || response.destroyed) {
    response.destroy()
    return
  }
  response.writeHead(statusCode, { 'cache-control': 'no-store' })
  response.end()
}
