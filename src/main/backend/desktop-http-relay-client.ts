import {
  DESKTOP_HTTP_DEFAULT_MAX_BYTES,
  DesktopHttpFetchResultSchema,
  type DesktopHttpFetchParams
} from '../../shared/backend/desktop-http-contract'

type ControlCall = (method: string, params: unknown, signal?: AbortSignal) => Promise<unknown>

const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304])

/** Rebuilds a fetch Response from main's buffered reply so callers keep their Response code paths. */
export function createDesktopHttpRelayFetch(
  call: ControlCall,
  method: string,
  lifetime: AbortSignal
): (
  url: string,
  init: RequestInit,
  maxBytes?: number,
  caCertificate?: string
) => Promise<Response> {
  return async (url, init, maxBytes, caCertificate) => {
    if (init.body != null && typeof init.body !== 'string') {
      throw new TypeError('Only text request bodies can be sent through Orca.')
    }
    const params: DesktopHttpFetchParams = {
      url,
      method: init.method ?? 'GET',
      headers: [...new Headers(init.headers).entries()],
      body: init.body ?? null,
      redirect: init.redirect ?? 'follow',
      maxBytes: Math.min(maxBytes ?? DESKTOP_HTTP_DEFAULT_MAX_BYTES, DESKTOP_HTTP_DEFAULT_MAX_BYTES),
      ...(caCertificate ? { caCertificate } : {})
    }
    const signal = init.signal ? AbortSignal.any([init.signal, lifetime]) : lifetime
    const result = DesktopHttpFetchResultSchema.parse(await call(method, params, signal))
    const body = NULL_BODY_STATUSES.has(result.status)
      ? null
      : result.bodyEncoding === 'text'
        ? result.body
        : Buffer.from(result.body, 'base64')
    const response = new Response(body, {
      status: result.status,
      statusText: result.statusText,
      headers: result.headers
    })
    Object.defineProperties(response, {
      url: { value: result.url },
      redirected: { value: result.redirected }
    })
    return response
  }
}
