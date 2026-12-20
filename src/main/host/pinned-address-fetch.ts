import http from 'node:http'
import https from 'node:https'
import type { LookupFunction } from 'node:net'
import { isIP } from 'node:net'
import { NULL_BODY_STATUSES, toWebBody } from '../network/readable-web-body'

export type PinnedEndpoint = { address: string }

function pinnedLookup(endpoints: PinnedEndpoint[]): LookupFunction {
  const addresses = endpoints.map(({ address }) => ({
    address,
    family: isIP(address.split('%')[0]) === 6 ? 6 : 4
  }))
  // Async like dns.lookup: tls.connect assumes the dial starts after it returns, so a sync
  // callback whose connect fails at once destroys the socket before any error listener exists.
  return (_hostname, options, callback) =>
    process.nextTick(() =>
      options.all
        ? callback(null, addresses)
        : callback(null, addresses[0].address, addresses[0].family)
    )
}

/** GET that connects only to the pre-validated addresses; URL host keeps Host/SNI, redirects are returned for the caller to re-validate. */
export function fetchWithPinnedAddresses(
  url: string,
  init: RequestInit,
  endpoints: PinnedEndpoint[]
): Promise<Response> {
  const { signal } = init
  if (signal?.aborted) {
    return Promise.reject(signal.reason)
  }
  const target = new URL(url)
  const client = target.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const request = client.get(
      target,
      { agent: false, lookup: pinnedLookup(endpoints), ...(signal ? { signal } : {}) },
      (response) => {
        try {
          resolve(toResponse(response, request))
        } catch (error) {
          response.destroy()
          request.destroy()
          reject(error)
        }
      }
    )
    request.on('error', reject)
  })
}

function toResponse(response: http.IncomingMessage, request: http.ClientRequest): Response {
  const headers = new Headers()
  for (const [key, value] of Object.entries(response.headers)) {
    if (value !== undefined) {
      headers.set(key, Array.isArray(value) ? value.join(', ') : value)
    }
  }
  const status = response.statusCode ?? 0
  if (status >= 300 && status < 400) {
    response.destroy()
    return new Response(null, { headers, status })
  }
  const bodyless = NULL_BODY_STATUSES.has(status)
  if (bodyless) {
    response.resume()
  }
  return new Response(bodyless ? null : toWebBody(response, () => request.destroy()), {
    headers,
    status
  })
}
