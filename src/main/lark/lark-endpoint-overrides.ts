import type { LarkAppSecret } from '#shared/connector-bot-lark-contract'

export const LARK_API_BASE_URL_ENV = 'ORCA_LARK_API_BASE_URL'
export const LARK_WS_ENDPOINT_BASE_URL_ENV = 'ORCA_LARK_WS_ENDPOINT_BASE_URL'

type LarkBaseUrlEnvName = typeof LARK_API_BASE_URL_ENV | typeof LARK_WS_ENDPOINT_BASE_URL_ENV

export class LarkEndpointOverrideError extends Error {
  override readonly name = 'LarkEndpointOverrideError'
}

const stripTrailingSlash = (url: string): string => url.replace(/\/+$/u, '')

// Reject ASCII control chars, backslashes, and internal whitespace (WHATWG URL strips \t/\r/\n).
const hasUnsafeUrlChars = (value: string): boolean =>
  /[\s\\]/.test(value) ||
  [...value].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f)

function validateLarkBaseUrlOverride(
  raw: string,
  envName: LarkBaseUrlEnvName | 'API base URL'
): string {
  const trimmed = raw.trim()
  function fail(detail: string): never {
    throw new LarkEndpointOverrideError(`Invalid ${envName}: ${detail}`)
  }
  if (!trimmed) {
    fail('value must not be empty or whitespace-only.')
  }
  if (hasUnsafeUrlChars(trimmed) || !/^https?:\/\/[^/?#]/i.test(trimmed)) {
    fail('expected a valid http or https URL.')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    fail('expected a valid http or https URL.')
  }
  const authority = trimmed.slice(parsed.protocol.length + 2).split(/[/?#]/, 1)[0] ?? ''
  if (parsed.username || parsed.password || authority.includes('@')) {
    fail('URL must not contain credentials.')
  }
  if (parsed.search || parsed.hash || /[?#]/.test(trimmed)) {
    fail('URL must not contain a query string or fragment.')
  }
  return stripTrailingSlash(`${parsed.origin}${parsed.pathname}`)
}

export function larkLogin(secret: LarkAppSecret, domainOverride?: string) {
  if (typeof secret === 'string') {
    return { appSecret: secret, baseUrl: domainOverride }
  }
  const baseUrl = validateLarkBaseUrlOverride(secret.apiBaseUrl, 'API base URL')
  if (!baseUrl.startsWith('https://')) {
    throw new LarkEndpointOverrideError('Invalid API base URL: HTTPS is required.')
  }
  return { appSecret: secret.value, baseUrl }
}

const readOverride = (envName: LarkBaseUrlEnvName, env: NodeJS.ProcessEnv): string | null => {
  const raw = env[envName]
  return raw === undefined || raw === '' ? null : validateLarkBaseUrlOverride(raw, envName)
}

const resolveLarkApiBaseUrl = (
  defaultBaseUrl: string,
  explicitBaseUrl?: string,
  env: NodeJS.ProcessEnv = process.env
): string =>
  stripTrailingSlash(explicitBaseUrl ?? readOverride(LARK_API_BASE_URL_ENV, env) ?? defaultBaseUrl)

const resolveLarkWsEndpointBaseUrl = (
  defaultBaseUrl: string,
  explicitBaseUrl?: string,
  env: NodeJS.ProcessEnv = process.env
): string =>
  stripTrailingSlash(
    explicitBaseUrl ??
      readOverride(LARK_WS_ENDPOINT_BASE_URL_ENV, env) ??
      readOverride(LARK_API_BASE_URL_ENV, env) ??
      defaultBaseUrl
  )

export const resolveLarkEndpoints = (
  defaultBaseUrl: string,
  explicitBaseUrl?: string,
  env: NodeJS.ProcessEnv = process.env
): { apiBaseUrl: string; wsBaseUrl: string } => ({
  apiBaseUrl: resolveLarkApiBaseUrl(defaultBaseUrl, explicitBaseUrl, env),
  wsBaseUrl: resolveLarkWsEndpointBaseUrl(defaultBaseUrl, explicitBaseUrl, env)
})
