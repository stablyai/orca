// Values shown as sent. Every other header keeps its name and has its value masked.
const VISIBLE_REQUEST_HEADERS = new Set([
  ':authority',
  ':method',
  ':scheme',
  'accept',
  'accept-encoding',
  'accept-language',
  'access-control-request-headers',
  'access-control-request-method',
  'cache-control',
  'connection',
  'content-length',
  'content-type',
  'dnt',
  'host',
  'origin',
  'pragma',
  'priority',
  'range',
  'sec-ch-ua',
  'sec-ch-ua-mobile',
  'sec-ch-ua-platform',
  'sec-fetch-dest',
  'sec-fetch-mode',
  'sec-fetch-site',
  'sec-fetch-user',
  'sec-gpc',
  'upgrade-insecure-requests',
  'user-agent',
  'x-requested-with'
])

/** A masked list this long may have been cut short. */
export const MAX_REQUEST_HEADERS = 100
const MAX_VISIBLE_VALUE_LENGTH = 200

/** Returns a copy safe to leave the main process, or undefined when `headers` is not a header map. */
export function maskRequestHeaders(headers: unknown): Record<string, string> | undefined {
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) {
    return undefined
  }
  // fromEntries, not assignment: assigning to `__proto__` would drop a header with that name.
  return Object.fromEntries(
    Object.entries(headers)
      .slice(0, MAX_REQUEST_HEADERS)
      .map(([name, raw]) => {
        const value = typeof raw === 'string' ? raw : String(raw)
        return [
          name,
          !VISIBLE_REQUEST_HEADERS.has(name.toLowerCase())
            ? `[masked, ${value.length} chars]`
            : value.length > MAX_VISIBLE_VALUE_LENGTH
              ? `${value.slice(0, MAX_VISIBLE_VALUE_LENGTH)}…`
              : value
        ]
      })
  )
}
