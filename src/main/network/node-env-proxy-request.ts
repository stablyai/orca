import type { ClientRequest, IncomingMessage } from 'node:http'
import { PassThrough, type Readable, type Transform } from 'node:stream'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import {
  dropIdleDirectSockets,
  dropIdleProxySockets,
  openDirectRequest,
  openProxiedRequest
} from './node-env-proxy-agent-pool'
import { NULL_BODY_STATUSES } from './readable-web-body'

const DEFAULT_IDLE_TIMEOUT_MS = 300_000
const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE'])
export const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

export const abortReason = (signal: AbortSignal): unknown =>
  signal.reason ?? new DOMException('The operation was aborted.', 'AbortError')

const isStaleSocketError = (error: Error): boolean =>
  'code' in error &&
  (error.code === 'ECONNRESET' || error.code === 'EPIPE' || error.code === 'ECONNABORTED')

function wrapDecodedStream(
  response: IncomingMessage,
  encoding: string | undefined
): { stream: Readable; decoded: boolean } {
  const enc = encoding?.trim().toLowerCase()
  const makeDecoder: (() => Transform) | null =
    enc === 'gzip' || enc === 'x-gzip'
      ? createGunzip
      : enc === 'deflate'
        ? createInflate
        : enc === 'br'
          ? createBrotliDecompress
          : null
  if (!makeDecoder) {
    return { stream: response, decoded: false }
  }
  if (response.headers['content-length']?.trim() === '0') {
    return { stream: response, decoded: true }
  }
  // Defer decoder creation until the first non-empty chunk so 0-byte chunked responses do not throw Z_BUF_ERROR.
  const out = new PassThrough()
  let decoder: Transform | null = null
  response.on('error', (error) => {
    decoder?.destroy(error)
    out.destroy(error)
  })
  response.on('data', (chunk: Buffer) => {
    if (out.destroyed || chunk.length === 0) {
      return
    }
    if (!decoder) {
      decoder = makeDecoder()
      decoder.on('error', (error) => out.destroy(error))
      decoder.pipe(out)
    }
    if (!decoder.write(chunk)) {
      response.pause()
      decoder.once('drain', () => response.resume())
    }
  })
  response.on('end', () => {
    if (!out.destroyed) {
      ;(decoder ?? out).end()
    }
  })
  out.on('close', () => {
    decoder?.destroy()
    if (!response.readableEnded) {
      response.destroy()
    }
  })
  return { stream: out, decoded: true }
}

function toManagedWebBody(
  stream: Readable,
  response: IncomingMessage,
  req: ClientRequest,
  cleanup: () => void
): ReadableStream<Uint8Array> {
  // Attach before async pull() runs so an error emitted on nextTick never crashes the process.
  stream.on('error', () => undefined)
  const chunks: AsyncIterator<Uint8Array> = stream[Symbol.asyncIterator]()
  const teardown = (): void => {
    if (stream !== response) {
      stream.destroy()
    }
    response.destroy()
    req.destroy()
    cleanup()
  }
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await chunks.next()
        if (done) {
          cleanup()
          controller.close()
        } else {
          controller.enqueue(value)
        }
      } catch (error) {
        teardown()
        controller.error(error)
      }
    },
    cancel: teardown
  })
}

function buildWebResponse(
  response: IncomingMessage,
  method: string,
  req: ClientRequest,
  cleanup: () => void,
  onStream: (stream: Readable) => void
): Response {
  const status = response.statusCode ?? 0
  const responseHeaders = new Headers()
  for (let i = 0; i < response.rawHeaders.length; i += 2) {
    responseHeaders.append(response.rawHeaders[i]!, response.rawHeaders[i + 1]!)
  }
  const bodyless = NULL_BODY_STATUSES.has(status) || method === 'HEAD'
  let webBody: ReadableStream<Uint8Array> | null = null
  if (!bodyless) {
    const { stream, decoded } = wrapDecodedStream(response, response.headers['content-encoding'])
    onStream(stream)
    if (decoded) {
      responseHeaders.delete('content-encoding')
      responseHeaders.delete('content-length')
    }
    webBody = toManagedWebBody(stream, response, req, cleanup)
  }
  const webResponse = new Response(webBody, {
    headers: responseHeaders,
    status,
    statusText: response.statusMessage
  })
  if (bodyless) {
    response.once('end', cleanup)
    response.once('close', cleanup)
    response.once('error', cleanup)
    response.resume()
  }
  return webResponse
}

type NodeHttpRequestOptions = {
  method: string
  headers: Headers
  body: Uint8Array<ArrayBuffer> | undefined
  signal: AbortSignal | undefined
  rejectRedirect: boolean
  ca?: readonly string[]
}

function sendNodeHttpRequest(
  proxyUrl: URL | null,
  targetUrl: URL,
  options: NodeHttpRequestOptions
): Promise<Response> {
  const { method, headers, body, signal, rejectRedirect, ca } = options
  if (signal?.aborted) {
    return Promise.reject(abortReason(signal))
  }
  return new Promise<Response>((resolve, reject) => {
    let settled = false
    let cleaned = false
    let activeReq: ClientRequest | null = null
    let activeConnectAbort: AbortController | null = null
    let activeResponse: IncomingMessage | null = null
    let activeStream: Readable | null = null

    const cleanup = (): void => {
      if (!cleaned) {
        cleaned = true
        signal?.removeEventListener('abort', onAbort)
      }
    }
    const destroyActive = (error?: Error): void => {
      activeConnectAbort?.abort(error)
      if (activeStream && activeStream !== activeResponse) {
        activeStream.destroy(error)
      }
      activeResponse?.destroy(error)
      activeReq?.destroy(error)
    }
    const fail = (error: unknown): void => {
      cleanup()
      if (!settled) {
        settled = true
        reject(error)
      }
    }
    const onAbort = (): void => {
      const reason = abortReason(signal!)
      destroyActive(reason instanceof Error ? reason : new Error(String(reason)))
      fail(reason)
    }

    signal?.addEventListener('abort', onAbort, { once: true })

    const send = (mayResend: boolean): void => {
      let attemptAnswered = false
      let attemptInformed = false
      let attemptTimedOut = false
      const connectAbort = new AbortController()
      let req: ClientRequest
      try {
        req = proxyUrl
          ? openProxiedRequest(proxyUrl, targetUrl, method, headers, connectAbort.signal, ca)
          : openDirectRequest(targetUrl, method, headers, ca)
      } catch (error) {
        destroyActive()
        fail(error)
        return
      }
      activeReq = req
      activeConnectAbort = connectAbort

      // 1xx responses mean the server received the call; a reset after that cannot safely be resent.
      req.on('information', () => {
        attemptInformed = true
      })
      // Matches undici's default headers/body idle timeout so callers without a signal cannot hang forever.
      req.setTimeout(DEFAULT_IDLE_TIMEOUT_MS, () => {
        if (cleaned || req !== activeReq) {
          return
        }
        attemptTimedOut = true
        const kind = proxyUrl ? 'Proxied' : 'Direct'
        const error = new Error(`${kind} request timed out after ${DEFAULT_IDLE_TIMEOUT_MS}ms`)
        destroyActive(error)
        fail(error)
      })
      req.on('error', (error) => {
        if (req !== activeReq) {
          return
        }
        // Retry idempotent methods once on a fresh socket when an idle keep-alive socket drops before headers.
        if (
          mayResend &&
          !settled &&
          !attemptAnswered &&
          !attemptInformed &&
          !attemptTimedOut &&
          !signal?.aborted &&
          req.reusedSocket &&
          IDEMPOTENT_METHODS.has(method) &&
          isStaleSocketError(error)
        ) {
          if (proxyUrl) {
            dropIdleProxySockets(proxyUrl, targetUrl)
          } else {
            dropIdleDirectSockets(targetUrl)
          }
          send(false)
          return
        }
        destroyActive(error)
        fail(error)
      })
      req.once('response', (response) => {
        if (settled || req !== activeReq) {
          response.destroy()
          return
        }
        attemptAnswered = true
        activeResponse = response
        const status = response.statusCode ?? 0
        if (rejectRedirect && REDIRECT_STATUSES.has(status)) {
          destroyActive()
          fail(new TypeError(`Unexpected redirect (${status})`))
          return
        }
        try {
          const webResponse = buildWebResponse(response, method, req, cleanup, (stream) => {
            activeStream = stream
          })
          settled = true
          resolve(webResponse)
        } catch (error) {
          destroyActive()
          fail(error)
        }
      })
      try {
        req.end(body)
      } catch (error) {
        destroyActive()
        fail(error)
      }
    }

    send(true)
  })
}

export function sendProxiedHttpRequest(
  proxyUrl: URL,
  targetUrl: URL,
  options: NodeHttpRequestOptions
): Promise<Response> {
  return sendNodeHttpRequest(proxyUrl, targetUrl, options)
}

export function sendDirectHttpRequest(
  targetUrl: URL,
  options: NodeHttpRequestOptions
): Promise<Response> {
  return sendNodeHttpRequest(null, targetUrl, options)
}
