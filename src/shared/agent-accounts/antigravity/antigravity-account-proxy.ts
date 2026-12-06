export const ANTIGRAVITY_PROXY_URL_MAX_LENGTH = 2048
export const ANTIGRAVITY_PROXY_BYPASS_MAX_LENGTH = 4096

/** Go net/http.ProxyFromEnvironment + golang.org/x/net/proxy compatible schemes ONLY. */
export const ANTIGRAVITY_PROXY_PROTOCOLS = new Set([
  'http:',
  'https:',
  'socks5:',
  'socks5h:'
] as const)

export const ANTIGRAVITY_PROXY_FAILURE_COPY = {
  tooLong: 'Proxy URL is too long.',
  invalid: 'Enter a valid proxy URL.',
  unsupportedProtocol: 'Use an http, https, socks5, or socks5h proxy URL.',
  missingHost: 'Proxy URL must include a host.',
  invalidComponents: 'Proxy URL cannot include a path, query string, or fragment.',
  controlCharacters: 'Proxy URL cannot contain whitespace or control characters.'
} as const

export type AntigravityProxyUrlFailureCode = keyof typeof ANTIGRAVITY_PROXY_FAILURE_COPY

export type AntigravityProxyUrlValidationResult =
  | { ok: true; value: string; hasCredentials: boolean; message?: undefined }
  | { ok: false; value: ''; code: AntigravityProxyUrlFailureCode; message: string }

export const ANTIGRAVITY_BYPASS_FAILURE_COPY = {
  tooLong: 'Proxy bypass rules are too long.',
  wildcardForbidden: 'Wildcard "*" bypass is not allowed on a dedicated account proxy.',
  controlCharacters: 'Proxy bypass rules cannot contain control characters.'
} as const

export type AntigravityBypassFailureCode = keyof typeof ANTIGRAVITY_BYPASS_FAILURE_COPY

export type AntigravityProxyBypassValidationResult =
  | { ok: true; value: string; rules: string[]; message?: undefined }
  | { ok: false; value: ''; code: AntigravityBypassFailureCode; message: string }

// Matches any whitespace or Unicode control character inside a proxy URL.
const PROXY_URL_FORBIDDEN_CHARS = /[\s\p{Cc}]/u
// Matches control characters other than LF/CR (which act as rule separators in bypass input).
const BYPASS_FORBIDDEN_CONTROL_CHARS = /(?!\n|\r)\p{Cc}/u
const PROTOCOL_SET: ReadonlySet<string> = ANTIGRAVITY_PROXY_PROTOCOLS

function invalidUrl(code: AntigravityProxyUrlFailureCode): AntigravityProxyUrlValidationResult {
  return { ok: false, value: '', code, message: ANTIGRAVITY_PROXY_FAILURE_COPY[code] }
}

function invalidBypass(code: AntigravityBypassFailureCode): AntigravityProxyBypassValidationResult {
  return { ok: false, value: '', code, message: ANTIGRAVITY_BYPASS_FAILURE_COPY[code] }
}

/** Validates and normalizes an Antigravity per-account proxy URL (empty clears the proxy). */
export function normalizeAntigravityProxyUrl(raw: unknown): AntigravityProxyUrlValidationResult {
  if (raw === null || raw === undefined) {
    return { ok: true, value: '', hasCredentials: false }
  }
  if (typeof raw !== 'string') {
    return invalidUrl('invalid')
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: true, value: '', hasCredentials: false }
  }
  if (trimmed.length > ANTIGRAVITY_PROXY_URL_MAX_LENGTH) {
    return invalidUrl('tooLong')
  }
  if (PROXY_URL_FORBIDDEN_CHARS.test(trimmed)) {
    return invalidUrl('controlCharacters')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return invalidUrl('invalid')
  }
  if (!PROTOCOL_SET.has(parsed.protocol)) {
    return invalidUrl('unsupportedProtocol')
  }
  if (!parsed.hostname) {
    return invalidUrl('missingHost')
  }
  if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
    return invalidUrl('invalidComponents')
  }
  const hasCredentials = Boolean(parsed.username || parsed.password)
  const auth = hasCredentials
    ? `${parsed.username}${parsed.password ? `:${parsed.password}` : ''}@`
    : ''
  return {
    ok: true,
    value: `${parsed.protocol}//${auth}${parsed.host}`,
    hasCredentials
  }
}

/** Validates and normalizes per-account proxy bypass rules; rejects bare `*` to prevent IP leaks. */
export function normalizeAntigravityProxyBypassRules(
  raw: unknown
): AntigravityProxyBypassValidationResult {
  if (raw === null || raw === undefined) {
    return { ok: true, value: '', rules: [] }
  }
  if (typeof raw !== 'string') {
    return invalidBypass('controlCharacters')
  }
  if (raw.length > ANTIGRAVITY_PROXY_BYPASS_MAX_LENGTH) {
    return invalidBypass('tooLong')
  }
  if (BYPASS_FORBIDDEN_CONTROL_CHARS.test(raw)) {
    return invalidBypass('controlCharacters')
  }
  const seen = new Set<string>()
  const rules: string[] = []
  for (const part of raw.split(/[;,\n\r]+/)) {
    const token = part.trim()
    if (!token) {
      continue
    }
    if (token === '*') {
      return invalidBypass('wildcardForbidden')
    }
    if (!seen.has(token)) {
      seen.add(token)
      rules.push(token)
    }
  }
  return { ok: true, value: rules.join(';'), rules }
}

/** Redacts credentials from a proxy URL for display; never echoes unparseable raw input. */
export function redactAntigravityProxyUrl(raw: string): string {
  const normalized = normalizeAntigravityProxyUrl(raw)
  if (!normalized.ok || !normalized.value) {
    return '[invalid proxy]'
  }
  try {
    const parsed = new URL(normalized.value)
    const auth = parsed.password ? '***:***@' : parsed.username ? '***@' : ''
    return `${parsed.protocol}//${auth}${parsed.host}`
  } catch {
    return '[invalid proxy]'
  }
}

/** Strips `://user:pass@` credential segments from diagnostics/error strings before surfacing them. */
export function scrubProxyCredentialsFromText(text: string): string {
  if (!text) {
    return text
  }
  return text.replace(/:\/\/([^@\s/]+)@/g, (_match, creds: string) =>
    creds.includes(':') ? '://***:***@' : '://***@'
  )
}
