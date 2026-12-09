import {
  request as httpRequest,
  type ClientRequest,
  type IncomingMessage,
  type OutgoingHttpHeaders
} from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import { PassThrough, type Readable, type Transform } from 'node:stream'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import {
  buildProxyAuthorizationHeader,
  HttpConnectProxyAgent,
  unbracketHost
} from '../../shared/network/websocket/env-proxy-websocket-agent'
import { NULL_BODY_STATUSES } from './readable-web-body'

const DEFAULT_USER_AGENT = 'node'
const DEFAULT_IDLE_TIMEOUT_MS = 300_000
export const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

export const abortReason = (signal: AbortSignal): unknown =>
  signal.reason ?? new DOMException('The operation was aborted.', 'AbortError')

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
      if (decoder) {
        decoder.end()
      } else {
        out.end()
      }
    }
  })
  out.on('close', () => {
    decoder?.destroy()
    response.destroy()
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

function openProxiedRequest(proxyUrl: URL, targetUrl: URL, method: string, headers: Headers) {
  const outgoingHeaders: OutgoingHttpHeaders = Object.fromEntries(headers)
  outgoingHeaders['accept-encoding'] ??= 'identity'
  outgoingHeaders['user-agent'] ??= DEFAULT_USER_AGENT
  if (targetUrl.protocol === 'https:') {
    // Proxy credentials belong only on the CONNECT handshake, never inside the tunneled request.
    delete outgoingHeaders['proxy-authorization']
    const agent = new HttpConnectProxyAgent(proxyUrl, targetUrl)
    const port = targetUrl.port ? Number(targetUrl.port) : 443
    return {
      req: httpsRequest(targetUrl, { agent, port, method, headers: outgoingHeaders }),
      agent
    }
  }
  const proxyHost = unbracketHost(proxyUrl.hostname)
  const proxyPort = proxyUrl.port
    ? Number(proxyUrl.port)
    : proxyUrl.protocol === 'https:'
      ? 443
      : 80
  const absoluteTarget = new URL(targetUrl.href)
  absoluteTarget.hash = ''
  outgoingHeaders.host ??= targetUrl.host
  const proxyAuth = buildProxyAuthorizationHeader(proxyUrl)
  if (proxyAuth) {
    outgoingHeaders['proxy-authorization'] = proxyAuth
  } else {
    delete outgoingHeaders['proxy-authorization']
  }
  // agent: false prevents recursive proxying under NODE_USE_ENV_PROXY=1.
  const opts = {
    host: proxyHost,
    port: proxyPort,
    method,
    path: absoluteTarget.href,
    headers: outgoingHeaders,
    agent: false as const
  }
  const req =
    proxyUrl.protocol === 'https:'
      ? httpsRequest({ ...opts, servername: isIP(proxyHost) ? '' : proxyHost })
      : httpRequest(opts)
  return { req, agent: null }
}

export function sendProxiedHttpRequest(
  proxyUrl: URL,
  targetUrl: URL,
  options: {
    method: string
    headers: Headers
    body: Uint8Array<ArrayBuffer> | undefined
    signal: AbortSignal | undefined
    rejectRedirect: boolean
  }
): Promise<Response> {
  const { method, headers, body, signal, rejectRedirect } = options
  if (signal?.aborted) {
    return Promise.reject(abortReason(signal))
  }
  const { req, agent } = openProxiedRequest(proxyUrl, targetUrl, method, headers)
  return new Promise<Response>((resolve, reject) => {
    let settled = false
    let cleaned = false
    let activeResponse: IncomingMessage | null = null
    let activeStream: Readable | null = null

    const cleanup = (): void => {
      if (!cleaned) {
        cleaned = true
        signal?.removeEventListener('abort', onAbort)
        agent?.destroy()
      }
    }
    const destroyActive = (error?: Error): void => {
      if (activeStream && activeStream !== activeResponse) {
        activeStream.destroy(error)
      }
      activeResponse?.destroy(error)
      req.destroy(error)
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
    // Matches undici's default headers/body idle timeout so callers without a signal cannot hang forever.
    req.setTimeout(DEFAULT_IDLE_TIMEOUT_MS, () => {
      const error = new Error(`Proxied request timed out after ${DEFAULT_IDLE_TIMEOUT_MS}ms`)
      destroyActive(error)
      fail(error)
    })
    req.on('error', (error) => {
      destroyActive(error)
      fail(error)
    })
    req.once('response', (response) => {
      if (settled) {
        response.destroy()
        return
      }
      activeResponse = response
      const status = response.statusCode ?? 0
      if (rejectRedirect && REDIRECT_STATUSES.has(status)) {
        destroyActive()
        fail(new TypeError(`Unexpected redirect (${status})`))
        return
      }
      try {
        const responseHeaders = new Headers()
        for (let i = 0; i < response.rawHeaders.length; i += 2) {
          responseHeaders.append(response.rawHeaders[i]!, response.rawHeaders[i + 1]!)
        }
        const bodyless = NULL_BODY_STATUSES.has(status) || method === 'HEAD'
        let webBody: ReadableStream<Uint8Array> | null = null
        if (!bodyless) {
          const { stream, decoded } = wrapDecodedStream(
            response,
            response.headers['content-encoding']
          )
          activeStream = stream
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
        settled = true
        resolve(webResponse)
      } catch (error) {
        destroyActive()
        fail(error)
      }
    })
    req.end(body)
  })
}
