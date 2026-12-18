/**
 * Sends one `orca http --key` request from main. Redirects come back as they are (see
 * api-key-http-rules.ts); the body is capped both ways and the whole call has a timeout.
 */
import type { ApiKeyEntry } from '../../shared/api-keys/api-keys-types'
import {
  API_KEY_HTTP_MAX_REQUEST_BYTES,
  API_KEY_HTTP_MAX_RESPONSE_BYTES,
  API_KEY_HTTP_TIMEOUT_MS,
  type ApiKeyHttpResult
} from '../../shared/api-keys/api-key-call-types'
import {
  attachApiKey,
  checkApiKeyTarget,
  checkCallerHeaders,
  checkQueryCollision,
  encodeResponseBody,
  scrubbedResponseHeaders
} from './api-key-http-rules'
import { scrubApiKeyBytes } from '../../shared/api-keys/api-key-scrub'
import { API_KEY_HTTP_METHODS } from '../../shared/api-keys/api-key-use-limits'

export type ApiKeyHttpRequest = {
  entry: ApiKeyEntry
  /** Null for the checks alone, before anyone is asked. */
  value: string | null
  url: string
  method: string
  headers: string[]
  /** base64; from the caller's stdin or file, never its argv. */
  body?: string
}

type Failure = Exclude<ApiKeyHttpResult, { status: 'ok' }>

export type ApiKeyHttpDeps = {
  fetch: typeof fetch
  allowLoopbackHttp: boolean
  timeoutMs?: number
  maxResponseBytes?: number
}

function decodeBody(body: string | undefined): Buffer | Failure | undefined {
  if (body === undefined) {
    return undefined
  }
  const bytes = Buffer.from(body, 'base64')
  return bytes.length > API_KEY_HTTP_MAX_REQUEST_BYTES
    ? { status: 'too_large', detail: 'The request body is over 512 KiB.' }
    : bytes
}

async function readCapped(response: Response, max: number): Promise<Buffer | null> {
  if (!response.body) {
    return Buffer.alloc(0)
  }
  const chunks: Buffer[] = []
  let size = 0
  const reader = response.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) {
      return Buffer.concat(chunks)
    }
    size += value.byteLength
    if (size > max) {
      await reader.cancel().catch(() => undefined)
      return null
    }
    chunks.push(Buffer.from(value))
  }
}

/** Null after the checks alone pass (`value` null); otherwise the caller's result. */
export async function sendApiKeyRequest(
  deps: ApiKeyHttpDeps,
  request: ApiKeyHttpRequest
): Promise<ApiKeyHttpResult | null> {
  const method = request.method.toUpperCase()
  if (!API_KEY_HTTP_METHODS.some((allowed) => allowed === method)) {
    return {
      status: 'invalid_request',
      detail: `Method must be one of ${API_KEY_HTTP_METHODS.join(', ')}.`
    }
  }
  // Before the host and before anyone is asked: the key's owner never let it do this.
  if (!request.entry.allowedMethods.some((allowed) => allowed === method)) {
    return {
      status: 'method_not_allowed',
      detail: `${request.entry.name} may not be sent with ${method}; it allows ${request.entry.allowedMethods.join(', ')}. The user can change this in Settings > API keys.`
    }
  }
  const target = checkApiKeyTarget(request.url, request.entry, deps.allowLoopbackHttp)
  if (!target.ok) {
    return { status: target.status, detail: target.detail }
  }
  const collision = checkQueryCollision(target.url, request.entry.attach)
  if (collision) {
    return { status: collision.status, detail: collision.detail }
  }
  const headers = checkCallerHeaders(request.headers, request.entry.attach)
  if (!headers.ok) {
    return { status: headers.status, detail: headers.detail }
  }
  const body = decodeBody(request.body)
  if (body !== undefined && !Buffer.isBuffer(body)) {
    return body
  }
  if (body !== undefined && (method === 'GET' || method === 'HEAD')) {
    return {
      status: 'invalid_request',
      detail: `${method} requests carry no body.`
    }
  }
  if (request.value === null) {
    return null
  }
  const outgoing = attachApiKey(target.url, headers.headers, request.entry.attach, request.value)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? API_KEY_HTTP_TIMEOUT_MS)
  try {
    const response = await deps.fetch(outgoing.url, {
      method,
      headers: outgoing.headers,
      ...(body !== undefined ? { body: new Uint8Array(body) } : {}),
      redirect: 'manual',
      signal: controller.signal
    })
    const bytes = await readCapped(
      response,
      deps.maxResponseBytes ?? API_KEY_HTTP_MAX_RESPONSE_BYTES
    )
    if (bytes === null) {
      return {
        status: 'too_large',
        detail: 'The response body is over 8 MiB.'
      }
    }
    const values = [request.value]
    return {
      status: 'ok',
      response: {
        status: response.status,
        headers: scrubbedResponseHeaders(response.headers.entries(), values),
        ...encodeResponseBody(scrubApiKeyBytes(bytes, values))
      }
    }
  } catch (error) {
    if (controller.signal.aborted) {
      return {
        status: 'timeout',
        detail: 'The API did not answer within 60 seconds.'
      }
    }
    // The error text can quote the URL, and a query key with it.
    return {
      status: 'failed',
      detail: `The request failed (${errorKind(error)}).`
    }
  } finally {
    clearTimeout(timer)
  }
}

function errorKind(error: unknown): string {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error
  const code = cause instanceof Error && 'code' in cause ? cause.code : undefined
  return typeof code === 'string' && /^[A-Z_]{2,40}$/.test(code) ? code : 'network error'
}
