// Optional base URL overrides for the Feishu/Lark connector's OpenAPI and WS endpoint discovery.
import { posix } from 'node:path'

export const LARK_API_BASE_URL_ENV = 'ORCA_LARK_API_BASE_URL'
export const LARK_WS_ENDPOINT_BASE_URL_ENV = 'ORCA_LARK_WS_ENDPOINT_BASE_URL'

const DEFAULT_LARK_OPEN_API_HOSTS = new Set([
  'open.feishu.cn',
  'open.larksuite.com',
  'open.larkoffice.com'
])

const lastWarnedOverride = new Map<string, string>()

function warnInvalidOverride(envName: string, raw: string): void {
  // Warn once per invalid value without retaining the raw value, which may contain credentials.
  let hash = 2166136261
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  const fingerprint = `${raw.length}:${(hash >>> 0).toString(16)}`
  if (lastWarnedOverride.get(envName) === fingerprint) {
    return
  }
  lastWarnedOverride.set(envName, fingerprint)
  console.warn(`[lark] ignoring invalid ${envName} override`)
}

function hasUnsafeCharacters(raw: string): boolean {
  for (const char of raw) {
    const code = char.charCodeAt(0)
    if (/\s/.test(char) || char === '\\' || code < 0x20 || code === 0x7f) {
      return true
    }
  }
  return false
}

function parseOverride(raw: string | undefined, envName: string): URL | null {
  if (raw === undefined || raw === '') {
    return null
  }
  if (hasUnsafeCharacters(raw) || !/^https?:\/\//i.test(raw)) {
    warnInvalidOverride(envName, raw)
    return null
  }
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    warnInvalidOverride(envName, raw)
    return null
  }
  const authority = raw.slice(raw.indexOf('://') + 3).split(/[/?#]/, 1)[0] ?? ''
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    !parsed.hostname ||
    !authority ||
    authority.includes('@') ||
    parsed.username ||
    parsed.password
  ) {
    warnInvalidOverride(envName, raw)
    return null
  }
  return parsed
}

function parseBaseUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : null
  } catch {
    return null
  }
}

function baseUrlFromParsed(url: URL): string {
  const pathname = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '')
  return `${url.origin}${pathname}${url.search}`
}

/** Strip trailing slashes from the path without touching query values. */
function normalizeLarkBaseUrl(baseUrl: string): string {
  const parsed = parseBaseUrl(baseUrl)
  return parsed ? baseUrlFromParsed(parsed) : baseUrl.replace(/\/+$/, '')
}

/** Override only default Lark OpenAPI hosts; explicit custom domains (e.g. FakeLarkServer) stay untouched. */
export function resolveLarkApiBaseUrl(
  defaultBaseUrl: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  const base = parseBaseUrl(defaultBaseUrl)
  if (!base || !DEFAULT_LARK_OPEN_API_HOSTS.has(base.hostname)) {
    return normalizeLarkBaseUrl(defaultBaseUrl)
  }
  const override = parseOverride(env[LARK_API_BASE_URL_ENV], LARK_API_BASE_URL_ENV)
  return override ? baseUrlFromParsed(override) : normalizeLarkBaseUrl(defaultBaseUrl)
}

/** WS endpoint discovery uses its own base URL, falling back to the API base URL when unset. */
export function resolveLarkWsEndpointBaseUrl(
  defaultBaseUrl: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  const base = parseBaseUrl(defaultBaseUrl)
  if (!base || !DEFAULT_LARK_OPEN_API_HOSTS.has(base.hostname)) {
    return defaultBaseUrl
  }
  const override =
    parseOverride(env[LARK_WS_ENDPOINT_BASE_URL_ENV], LARK_WS_ENDPOINT_BASE_URL_ENV) ??
    parseOverride(env[LARK_API_BASE_URL_ENV], LARK_API_BASE_URL_ENV)
  return override ? baseUrlFromParsed(override) : defaultBaseUrl
}

/** Join a request path onto a base URL, keeping any base path prefix, trailing slash and query string. */
export function joinLarkRequestUrl(baseUrl: string, requestPath: string): string {
  const base = parseBaseUrl(baseUrl)
  if (!base) {
    return `${baseUrl.replace(/\/+$/, '')}${requestPath}`
  }
  const queryIndex = requestPath.indexOf('?')
  const pathPart = queryIndex === -1 ? requestPath : requestPath.slice(0, queryIndex)
  const requestSearch = queryIndex === -1 ? '' : requestPath.slice(queryIndex)
  const basePath = base.pathname === '/' ? '' : base.pathname.replace(/\/+$/, '')
  const pathname = pathPart ? posix.join(basePath, pathPart) : basePath || '/'
  const search =
    base.search && requestSearch
      ? `${base.search}&${requestSearch.slice(1)}`
      : base.search || requestSearch
  return `${base.origin}${pathname}${search}`
}
