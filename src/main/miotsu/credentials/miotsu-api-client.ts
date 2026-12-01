import { resolveMiotsuApiRequestUrl } from '../../../shared/miotsu/miotsu-api-request'
import type { MiotsuAuthenticationPin } from '../../../shared/miotsu/miotsu-connection-types'
import type {
  MiotsuCredentialError,
  MiotsuStoredConnection
} from '../../../shared/miotsu/miotsu-credential-types'
import { readFetchResponseBytesWithinLimit } from '../../../shared/network/fetch-response-body'
import { systemMiotsuDiscoveryTransport } from '../discovery/miotsu-discovery-fetch'

const ERROR_BODY_MAX_BYTES = 64 * 1024
const SUCCESS_BODY_MAX_BYTES = 1024 * 1024
const DEFAULT_TIMEOUT_MS = 30_000

export type MiotsuApiTransport = {
  request(url: string, init: RequestInit, addresses: readonly string[]): Promise<Response>
}

export type MiotsuApiRequest = {
  connection: Pick<MiotsuStoredConnection, 'apiBaseUrl' | 'pinnedAddresses' | 'authentication'>
  token: string
  path: string
  method?: 'GET' | 'DELETE'
  transport?: MiotsuApiTransport
  timeoutMs?: number
}

export type MiotsuApiResponse =
  | { ok: true; status: number; json: unknown }
  | { ok: false; error: MiotsuCredentialError }

/**
 * Sends one credential-bearing request to the pinned API address. Redirects are never followed:
 * a credential must not reach an address discovery did not pin. REQ-039, REQ-043 and REQ-052.
 */
export async function requestMiotsuApi(request: MiotsuApiRequest): Promise<MiotsuApiResponse> {
  const resolved = resolveMiotsuApiRequestUrl(
    request.connection.apiBaseUrl,
    request.path,
    request.connection.pinnedAddresses
  )
  if (!resolved.ok) {
    return {
      ok: false,
      error: {
        code: 'invalid_request',
        message: `Kairo cannot build the Miotsu API request: ${resolved.reason}`
      }
    }
  }
  const transport = request.transport ?? systemMiotsuDiscoveryTransport
  const method = request.method ?? 'GET'
  let response: Response
  try {
    response = await transport.request(
      resolved.url,
      {
        method,
        headers: {
          Accept: 'application/json',
          ...authenticationHeader(request.connection.authentication, request.token)
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(request.timeoutMs ?? DEFAULT_TIMEOUT_MS)
      },
      resolved.addresses
    )
  } catch (error) {
    return { ok: false, error: mapTransportFailure(error) }
  }

  if (response.status >= 300 && response.status < 400) {
    await cancelBody(response)
    return {
      ok: false,
      error: {
        code: 'redirect_rejected',
        message:
          'The Miotsu API redirected a credential-bearing request. Kairo will not follow it; re-run discovery.',
        status: response.status
      }
    }
  }
  if (response.status < 200 || response.status >= 300) {
    const body = await readBody(response, ERROR_BODY_MAX_BYTES)
    await cancelBody(response)
    return { ok: false, error: mapStatusFailure(response.status, body) }
  }
  if (method === 'DELETE' || response.status === 204) {
    await cancelBody(response)
    return { ok: true, status: response.status, json: null }
  }
  const body = await readBody(response, SUCCESS_BODY_MAX_BYTES)
  if (body === null) {
    return {
      ok: false,
      error: {
        code: 'invalid_response',
        message: 'The Miotsu API response was too large or unreadable.',
        status: response.status
      }
    }
  }
  try {
    return { ok: true, status: response.status, json: JSON.parse(body) }
  } catch {
    return {
      ok: false,
      error: {
        code: 'invalid_response',
        message: 'The Miotsu API did not return valid JSON.',
        status: response.status
      }
    }
  }
}

export function mapStatusFailure(status: number, body: string | null): MiotsuCredentialError {
  if (status === 401) {
    return {
      code: 'reauth_required',
      message: 'The Miotsu token is invalid, expired or revoked. Connect again with a new token.',
      status
    }
  }
  if (status === 403) {
    const code = errorCode(body)
    if (code === 'insufficient_scope') {
      return {
        code: 'insufficient_scope',
        message: 'The Miotsu token lacks the scope this action needs.',
        status,
        detail: code
      }
    }
    return {
      code: 'forbidden',
      message: 'Miotsu refused this action for the token owner. Check the account permission.',
      status,
      ...(code === null ? {} : { detail: code })
    }
  }
  if (status === 404) {
    return {
      code: 'not_visible',
      message: 'Miotsu did not find that resource, or the token cannot see it.',
      status
    }
  }
  if (status === 409) {
    const code = errorCode(body)
    return {
      code: 'conflict',
      message: 'Miotsu reported a conflict for this action.',
      status,
      ...(code === null ? {} : { detail: code })
    }
  }
  if (status === 412) {
    return {
      code: 'precondition_failed',
      message: 'The Miotsu resource changed before this action; re-read it and try again.',
      status
    }
  }
  if (status === 428) {
    return {
      code: 'precondition_required',
      message: 'Miotsu requires a precondition for this action; re-read the resource first.',
      status
    }
  }
  if (status === 429) {
    return {
      code: 'rate_limited',
      message: 'Miotsu rate-limited this request. Try again shortly.',
      status,
      retryable: true
    }
  }
  if (status >= 500) {
    return {
      code: 'server_error',
      message: 'The Miotsu instance is temporarily unavailable.',
      status,
      retryable: true
    }
  }
  return {
    code: 'invalid_response',
    message: `Miotsu returned an unexpected HTTP status ${status}.`,
    status
  }
}

export function authenticationHeader(
  pin: MiotsuAuthenticationPin,
  token: string
): Record<string, string> {
  return pin.header === 'Authorization'
    ? { Authorization: `Bearer ${token}` }
    : { 'x-api-key': token }
}

function errorCode(body: string | null): string | null {
  if (body === null) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(body)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'error' in parsed &&
      typeof parsed.error === 'object' &&
      parsed.error !== null &&
      'code' in parsed.error &&
      typeof parsed.error.code === 'string'
    ) {
      return parsed.error.code
    }
  } catch {}
  return null
}

async function readBody(response: Response, maxBytes: number): Promise<string | null> {
  try {
    const bytes = await readFetchResponseBytesWithinLimit(response, maxBytes)
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

async function cancelBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined)
}

function mapTransportFailure(error: unknown): MiotsuCredentialError {
  if (isTlsFailure(error)) {
    return {
      code: 'transport',
      message: 'The Miotsu TLS certificate is not trusted by this host.',
      detail: 'tls_untrusted'
    }
  }
  return {
    code: 'transport',
    message: 'Kairo could not reach the Miotsu API.',
    retryable: true
  }
}

function isTlsFailure(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false
  }
  if ('cause' in error && isTlsFailure(error.cause)) {
    return true
  }
  const code = 'code' in error && typeof error.code === 'string' ? error.code : ''
  if (
    code.startsWith('ERR_TLS_') ||
    code.startsWith('ERR_SSL_') ||
    code === 'EPROTO' ||
    code.includes('CERT')
  ) {
    return true
  }
  const message = 'message' in error && typeof error.message === 'string' ? error.message : ''
  return /certificate|self[- ]signed|cert_|ssl/i.test(message)
}
