import { URL } from 'node:url'
import {
  FetchResponseBodyTooLargeError,
  readFetchResponseTextWithinLimit
} from '../../shared/network/fetch-response-body'
import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { mainSessionFetch } from '../network/main-session-fetch'

export const MAX_RESPONSE_BYTES = 1024 * 1024

export function postJsonForJson(url: string, body: unknown, timeoutMs: number): Promise<unknown> {
  return postRaw(
    url,
    JSON.stringify(body),
    {
      'content-type': 'application/json',
      accept: 'application/json'
    },
    timeoutMs
  )
}

export function postBodyForJson({
  url,
  body,
  headers,
  timeoutMs
}: {
  readonly url: string
  readonly body: string
  readonly headers: Record<string, string>
  readonly timeoutMs: number
}): Promise<unknown> {
  return postRaw(url, body, { ...headers, accept: 'application/json' }, timeoutMs)
}

async function postRaw(
  url: string,
  body: string,
  headers: Record<string, string>,
  timeoutMs: number
): Promise<unknown> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('diagnostic endpoint configuration is invalid')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('diagnostic endpoint must use http(s)')
  }

  const signal = AbortSignal.timeout(timeoutMs)
  const networkFailure = (): Error =>
    new Error(
      signal.aborted ? 'diagnostic network request timed out' : 'diagnostic network request failed'
    )

  let response: Response
  try {
    // Route through Orca's proxy-aware main HTTP stack and never follow redirects with upload tokens.
    response = await mainSessionFetch(parsed.href, {
      method: 'POST',
      headers,
      body,
      redirect: 'error',
      signal
    })
  } catch {
    // Network errors may expose endpoint hostnames across renderer IPC.
    throw networkFailure()
  }

  const status = response.status
  if (status < 200 || status >= 300) {
    await cancelUnreadResponseBody(response)
    // Errors reach renderer IPC; response bodies may expose infrastructure details.
    throw new Error(`HTTP ${status}`)
  }

  let text: string
  try {
    // Aborting the fetch signal errors the body stream, so the deadline also bounds this read.
    text = await readFetchResponseTextWithinLimit(response, MAX_RESPONSE_BYTES)
  } catch (error) {
    if (error instanceof FetchResponseBodyTooLargeError) {
      throw new Error('diagnostic response exceeded size limit')
    }
    throw networkFailure()
  }

  if (text.length === 0) {
    return {}
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`malformed JSON response (HTTP ${status})`)
  }
}
