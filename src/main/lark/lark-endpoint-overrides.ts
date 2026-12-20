// Optional env base URL overrides for Feishu/Lark OpenAPI REST and WS endpoint discovery.
export const LARK_API_BASE_URL_ENV = 'ORCA_LARK_API_BASE_URL'
export const LARK_WS_ENDPOINT_BASE_URL_ENV = 'ORCA_LARK_WS_ENDPOINT_BASE_URL'

export type LarkBaseUrlEnvName = typeof LARK_API_BASE_URL_ENV | typeof LARK_WS_ENDPOINT_BASE_URL_ENV

export type LarkBaseUrlRefusal =
  | 'empty'
  | 'too-long'
  | 'invalid'
  | 'protocol'
  | 'credentials'
  | 'query'

export type LarkBaseUrlValidationResult =
  | { ok: true; value: string; reason?: undefined; message?: undefined }
  | { ok: false; value: ''; reason: LarkBaseUrlRefusal; message: string }

const LARK_BASE_URL_MAX_LENGTH = 2048

export class LarkEndpointOverrideError extends Error {
  readonly envName: LarkBaseUrlEnvName
  readonly reason: LarkBaseUrlRefusal

  constructor(envName: LarkBaseUrlEnvName, reason: LarkBaseUrlRefusal, detail: string) {
    super(`Invalid ${envName}: ${detail}`)
    this.name = 'LarkEndpointOverrideError'
    this.envName = envName
    this.reason = reason
  }
}

// Reject ASCII control chars, backslashes, and internal whitespace (WHATWG URL strips \t/\r/\n).
function hasUnsafeUrlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x20 || code === 0x7f || code === 0x5c) {
      return true
    }
  }
  return /\s/.test(value)
}

/** Validate an http(s) base URL with no credentials, query, or fragment and strip trailing slashes. */
export function normalizeLarkBaseUrlOverride(value: unknown): LarkBaseUrlValidationResult {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (!trimmed) {
    return {
      ok: false,
      value: '',
      reason: 'empty',
      message: 'value must not be empty or whitespace-only.'
    }
  }
  if (trimmed.length > LARK_BASE_URL_MAX_LENGTH) {
    return { ok: false, value: '', reason: 'too-long', message: 'URL is too long.' }
  }
  if (hasUnsafeUrlChars(trimmed)) {
    return {
      ok: false,
      value: '',
      reason: 'invalid',
      message: 'expected a valid http or https URL.'
    }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return {
      ok: false,
      value: '',
      reason: 'invalid',
      message: 'expected a valid http or https URL.'
    }
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, value: '', reason: 'protocol', message: 'URL must use http or https.' }
  }
  if (!/^https?:\/\//i.test(trimmed)) {
    return {
      ok: false,
      value: '',
      reason: 'invalid',
      message: 'expected a valid http or https URL.'
    }
  }
  const afterScheme = trimmed.slice(parsed.protocol.length + 2)
  const authorityEnd = afterScheme.search(/[/?#]/)
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd)
  if (!authority) {
    return {
      ok: false,
      value: '',
      reason: 'invalid',
      message: 'expected a valid http or https URL.'
    }
  }
  if (parsed.username || parsed.password || authority.includes('@')) {
    return {
      ok: false,
      value: '',
      reason: 'credentials',
      message: 'URL must not contain credentials.'
    }
  }
  if (parsed.search || parsed.hash || trimmed.includes('?') || trimmed.includes('#')) {
    return {
      ok: false,
      value: '',
      reason: 'query',
      message: 'URL must not contain a query string or fragment.'
    }
  }
  return { ok: true, value: `${parsed.origin}${parsed.pathname}`.replace(/\/+$/u, '') }
}

function readLarkBaseUrlOverride(
  envName: LarkBaseUrlEnvName,
  env: NodeJS.ProcessEnv
): string | null {
  const raw = env[envName]
  if (raw === undefined || raw === '') {
    return null
  }
  const normalized = normalizeLarkBaseUrlOverride(raw)
  if (!normalized.ok) {
    throw new LarkEndpointOverrideError(envName, normalized.reason, normalized.message)
  }
  return normalized.value
}

export function resolveLarkApiBaseUrl(
  defaultBaseUrl: string,
  explicitBaseUrl?: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  if (explicitBaseUrl !== undefined) {
    return explicitBaseUrl.replace(/\/+$/u, '')
  }
  return readLarkBaseUrlOverride(LARK_API_BASE_URL_ENV, env) ?? defaultBaseUrl.replace(/\/+$/u, '')
}

export function resolveLarkWsEndpointBaseUrl(
  defaultBaseUrl: string,
  explicitBaseUrl?: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  if (explicitBaseUrl !== undefined) {
    return explicitBaseUrl.replace(/\/+$/u, '')
  }
  return (
    readLarkBaseUrlOverride(LARK_WS_ENDPOINT_BASE_URL_ENV, env) ??
    readLarkBaseUrlOverride(LARK_API_BASE_URL_ENV, env) ??
    defaultBaseUrl.replace(/\/+$/u, '')
  )
}

export function joinLarkRequestUrl(baseUrl: string, path: string): string {
  const cleanBase = baseUrl.replace(/\/+$/u, '')
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  return `${cleanBase}${normalizedPath}`
}

export function sanitizeLarkUrlForLog(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/u, '')
  } catch {
    return url.split(/[?#]/, 1)[0]?.replace(/\/+$/u, '') ?? ''
  }
}
