/**
 * The checks `orca http --key` runs before and after a request, kept free of I/O so each can be
 * tested on its own: the target must be https on one of the key's exact hosts, the caller's headers
 * may not touch the key's header or param, the key goes on the request one way only, and any copy of
 * it the server echoes back is replaced before the caller sees it.
 *
 * Redirects are never followed: the 3xx comes back to the caller as is, so the key is sent to the URL
 * the caller named and nowhere else. A caller that wants the new place calls it again, and the same
 * host check applies.
 */
import type { ApiKeyAttach, ApiKeyEntry } from '../../shared/api-keys/api-keys-types'
import { isReservedApiKeyHeader } from '../../shared/api-keys/api-key-validation'
import { apiKeyEchoForms, scrubApiKeyText } from '../../shared/api-keys/api-key-scrub'

export const API_KEY_HTTP_MAX_HEADERS = 64
const SHOWN_TARGET_MAX = 300

type RuleFailure = {
  ok: false
  status: 'host_not_allowed' | 'invalid_request'
  detail: string
}

export type ApiKeyTargetCheck = { ok: true; url: URL } | RuleFailure

/**
 * `allowLoopbackHttp` is true only in e2e builds, for a local test server: plain http to 127.0.0.1 or
 * localhost, and still only when that exact host:port is on the key's list.
 */
export function checkApiKeyTarget(
  rawUrl: string,
  entry: Pick<ApiKeyEntry, 'name' | 'allowedHosts'>,
  allowLoopbackHttp = false
): ApiKeyTargetCheck {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return {
      ok: false,
      status: 'invalid_request',
      detail: 'The URL is not a valid absolute URL.'
    }
  }
  if (url.username || url.password) {
    return {
      ok: false,
      status: 'invalid_request',
      detail: 'The URL may not carry a user name or password.'
    }
  }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost'
  const schemeOk =
    url.protocol === 'https:' || (allowLoopbackHttp && loopback && url.protocol === 'http:')
  if (!schemeOk) {
    return {
      ok: false,
      status: 'host_not_allowed',
      detail: 'Only https URLs can carry a key.'
    }
  }
  if (!entry.allowedHosts.includes(url.host)) {
    return {
      ok: false,
      status: 'host_not_allowed',
      detail: `${url.host} is not one of the hosts ${entry.name} may be sent to (${entry.allowedHosts.join(', ')}).`
    }
  }
  return { ok: true, url }
}

/**
 * The request as the person approving it sees it: scheme, host and path, and the query's names with
 * their values left out (`?limit=&cursor=`). Shown in the confirm only; the record keeps host and
 * method. Names are re-encoded so a decoded line break can't draw a fake line in the dialog.
 */
export function describeApiKeyRequestTarget(url: URL): string {
  const names = [...new Set(url.searchParams.keys())]
  const query =
    names.length > 0 ? `?${names.map((name) => `${encodeURIComponent(name)}=`).join('&')}` : ''
  const shown = `${url.protocol}//${url.host}${url.pathname}${query}`
  return shown.length > SHOWN_TARGET_MAX ? `${shown.slice(0, SHOWN_TARGET_MAX - 1)}…` : shown
}

export type ApiKeyHeaderCheck = { ok: true; headers: [string, string][] } | RuleFailure

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/

/** `K: V` lines from the caller. Refuses one that would replace or duplicate the key's own header. */
export function checkCallerHeaders(
  lines: readonly string[],
  attach: ApiKeyAttach
): ApiKeyHeaderCheck {
  if (lines.length > API_KEY_HTTP_MAX_HEADERS) {
    return {
      ok: false,
      status: 'invalid_request',
      detail: `At most ${API_KEY_HTTP_MAX_HEADERS} headers.`
    }
  }
  const headers: [string, string][] = []
  for (const line of lines) {
    const colon = line.indexOf(':')
    const name = colon > 0 ? line.slice(0, colon).trim() : ''
    const value = colon > 0 ? line.slice(colon + 1).trim() : ''
    // fetch takes only byte-string values, so a character past U+00FF would fail after approval.
    if (!HEADER_NAME.test(name) || /[\r\n\0\u0100-\uffff]/.test(value)) {
      return {
        ok: false,
        status: 'invalid_request',
        detail: `Header "${name || line.slice(0, 40)}" is not a valid "Name: value" line.`
      }
    }
    if (attach.kind === 'header' && name.toLowerCase() === attach.header.toLowerCase()) {
      return {
        ok: false,
        status: 'invalid_request',
        detail: `The ${attach.header} header is where Orca puts the key; don't set it yourself.`
      }
    }
    if (isReservedApiKeyHeader(name)) {
      return {
        ok: false,
        status: 'invalid_request',
        detail: `Orca sets the ${name} header itself.`
      }
    }
    headers.push([name, value])
  }
  return { ok: true, headers }
}

/** Refuses a URL that already names the key's query param, so the caller can't pick its value. */
export function checkQueryCollision(url: URL, attach: ApiKeyAttach): RuleFailure | null {
  if (attach.kind !== 'query' || !url.searchParams.has(attach.param)) {
    return null
  }
  return {
    ok: false,
    status: 'invalid_request',
    detail: `The ${attach.param} query parameter is where Orca puts the key; leave it out of the URL.`
  }
}

/** The URL and headers the request goes out with. Only main ever holds this. */
export function attachApiKey(
  url: URL,
  headers: readonly [string, string][],
  attach: ApiKeyAttach,
  value: string
): { url: string; headers: [string, string][] } {
  if (attach.kind === 'query') {
    const withKey = new URL(url.href)
    withKey.searchParams.set(attach.param, value)
    return { url: withKey.href, headers: [...headers] }
  }
  return {
    url: url.href,
    headers: [...headers, [attach.header, `${attach.prefix ?? ''}${value}`]]
  }
}

/**
 * Response headers as the caller gets them: lowercase names, values scrubbed. A header whose name
 * holds a copy of the key is left out; names arrive lowercased, so they are matched in any case. The
 * map has no prototype, so a header named `constructor` or `__proto__` is kept as the server sent it.
 */
export function scrubbedResponseHeaders(
  headers: Iterable<[string, string]>,
  values: readonly string[]
): Record<string, string> {
  const forms = apiKeyEchoForms(values).map((form) => form.toLowerCase())
  const out: Record<string, string> = Object.create(null)
  for (const [name, value] of headers) {
    const key = name.toLowerCase()
    if (forms.some((form) => key.includes(form))) {
      continue
    }
    const clean = scrubApiKeyText(value, values)
    out[key] = Object.hasOwn(out, key) ? `${out[key]}, ${clean}` : clean
  }
  return out
}

/** UTF-8 text when the bytes are valid UTF-8, base64 otherwise. */
export function encodeResponseBody(bytes: Buffer): {
  body: string
  bodyEncoding: 'utf8' | 'base64'
} {
  try {
    return {
      // A leading byte order mark is part of the body the server sent, so it stays.
      body: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
      bodyEncoding: 'utf8'
    }
  } catch {
    return { body: bytes.toString('base64'), bodyEncoding: 'base64' }
  }
}
