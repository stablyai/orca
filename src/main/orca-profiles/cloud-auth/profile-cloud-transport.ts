export type OrcaCloudTransportFailure =
  | 'dns'
  | 'tls'
  | 'proxy'
  | 'offline'
  | 'timeout'
  | 'redirect'
  | 'connection-lost'
  | 'unknown'

export type OrcaCloudTransportErrorFacts = { names: string[]; details: string[]; haystack: string }

type ErrorLike = { name?: unknown; message?: unknown; code?: unknown; cause?: unknown }

const MAX_CAUSE_DEPTH = 5
const MAX_DETAIL_LENGTH = 200

// Transport text only reaches toasts/logs, so drop any URL query and userinfo
// (the parts that could carry a secret) and bound its length.
const URL_AUTHORITY_USERINFO = /[^\s/@]+(?::[^\s/@]*)?@/y

// Scans each `://` once and walks back over only the unscanned scheme characters, so long hyphenated paths stay linear.
function redactUserinfo(value: string): string {
  let out = ''
  let from = 0
  for (let sep = value.indexOf('://'); sep !== -1; sep = value.indexOf('://', from)) {
    let start = sep
    while (start > from && /[a-z0-9+.-]/i.test(value[start - 1])) {
      start -= 1
    }
    while (start < sep && !/[a-z]/i.test(value[start])) {
      start += 1
    }
    URL_AUTHORITY_USERINFO.lastIndex = sep + 3
    const userinfo = start < sep ? URL_AUTHORITY_USERINFO.exec(value) : null
    if (userinfo) {
      out += `${value.slice(from, sep)}://[redacted]@`
      from = sep + 3 + userinfo[0].length
    } else {
      out += value.slice(from, sep + 3)
      from = sep + 3
    }
  }
  return out + value.slice(from)
}

function sanitizeDetail(value: string): string {
  return redactUserinfo(value)
    .split(/\s+/)
    .map((token) => (token.includes('?') ? '[url]' : token))
    .join(' ')
    .trim()
    .slice(0, MAX_DETAIL_LENGTH)
}

export class OrcaCloudTransportError extends Error {
  readonly detail: string

  constructor(
    public readonly category: OrcaCloudTransportFailure,
    detail: string,
    options?: { cause?: unknown }
  ) {
    const capped = sanitizeDetail(detail) || 'unknown transport failure'
    super(`orca_cloud_transport_${category}: ${capped}`, options)
    this.name = 'OrcaCloudTransportError'
    this.detail = capped
  }

  // Prior-art alias (OrcaWin branch) so callers migrated from `failure` keep working.
  get failure(): OrcaCloudTransportFailure {
    return this.category
  }
}

// Structural, not `instanceof Error`: DOMException timeouts and Chromium's
// rejection objects carry name/message without a stable prototype here.
function isErrorLike(value: unknown): value is ErrorLike {
  return typeof value === 'object' && value !== null && ('message' in value || 'name' in value)
}

export function collectErrorFacts(error: unknown): OrcaCloudTransportErrorFacts {
  const names: string[] = []
  const details: string[] = []
  let current: unknown = error
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && isErrorLike(current); depth += 1) {
    const name = typeof current.name === 'string' ? current.name : ''
    const message = typeof current.message === 'string' ? current.message : ''
    const code =
      typeof current.code === 'string' || typeof current.code === 'number'
        ? String(current.code)
        : ''
    if (name) {
      names.push(name)
    }
    const detail = sanitizeDetail([code, message].filter(Boolean).join(': '))
    if (detail) {
      details.push(detail)
    }
    current = current.cause
  }
  return { names, details, haystack: details.join(' | ').toLowerCase() }
}

export function classifyTransportFailure(
  facts: OrcaCloudTransportErrorFacts
): OrcaCloudTransportFailure {
  const matches = (pattern: RegExp): boolean => pattern.test(facts.haystack)

  // The only abort these requests carry is the 30s AbortSignal.timeout.
  if (facts.names.includes('TimeoutError') || facts.names.includes('AbortError')) {
    return 'timeout'
  }
  if (
    matches(
      /etimedout|und_err_(connect_|headers_|body_)?timeout|err_(connection_)?timed_out|err_aborted/
    )
  ) {
    return 'timeout'
  }
  if (matches(/unexpected redirect|redirect (mode|policy|count)|err_(unsafe_|too_many_)redirect/)) {
    return 'redirect'
  }
  // DNS before TLS so a hostname containing "cert" is not mistaken for a cert failure.
  if (matches(/enotfound|eai_again|err_name_not_resolved|err_name_resolution_failed/)) {
    return 'dns'
  }
  // Bare `cert`: Node reports CERT_* without an err_ prefix (e.g. skewed-clock expiry).
  if (matches(/cert|err_ssl|err_tls|self.signed|unable_to_verify|eproto/)) {
    return 'tls'
  }
  if (matches(/err_proxy|err_tunnel_connection_failed|proxy_auth/)) {
    return 'proxy'
  }
  if (
    matches(
      /err_internet_disconnected|err_network_changed|err_address_unreachable|enetunreach|enetdown|ehostunreach/
    )
  ) {
    return 'offline'
  }
  if (
    matches(
      /econnreset|econnrefused|econnaborted|epipe|und_err_socket|err_connection_|err_empty_response|err_socket_not_connected/
    )
  ) {
    return 'connection-lost'
  }
  return 'unknown'
}

export function describeOrcaCloudTransportError(error: OrcaCloudTransportError): string {
  const chain = collectErrorFacts(error.cause ?? error).details.join(' <- ')
  return `${error.category} ${error.detail}${chain ? ` [${chain}]` : ''}`
}

export function toOrcaCloudTransportError(error: unknown): OrcaCloudTransportError {
  if (error instanceof OrcaCloudTransportError) {
    return error
  }
  const facts = collectErrorFacts(error)
  const category = classifyTransportFailure(facts)
  // Deepest level's own `code: message`; never pair an outer code with an inner message.
  const detail = facts.details.at(-1) || sanitizeDetail(String(error))
  return new OrcaCloudTransportError(category, detail, { cause: error })
}

// No retry around this: authorization codes are single-use, so retrying could mask
// a transport failure as a misleading invalid_code; user-level retry already exists.
export function throwOrcaCloudTransportError(error: unknown): never {
  throw toOrcaCloudTransportError(error)
}
