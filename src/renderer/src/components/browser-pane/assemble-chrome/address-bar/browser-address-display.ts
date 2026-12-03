export type UnfocusedBrowserAddressParts = {
  host: string
  rest: string
}

/**
 * Format an HTTP(S) URL for an unfocused address bar by hiding the scheme and splitting host from path/query/hash.
 * Returns null for empty values, non-HTTP(S) schemes, credentialed URLs, or drafts with surrounding whitespace.
 */
export function splitUnfocusedBrowserAddress(value: string): UnfocusedBrowserAddressParts | null {
  if (!value || value !== value.trim()) {
    return null
  }
  if (!/^https?:\/\//i.test(value)) {
    return null
  }
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return null
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.host) {
    return null
  }
  if (parsed.username || parsed.password) {
    return null
  }
  const pathname = parsed.pathname === '/' ? '' : parsed.pathname
  return {
    host: parsed.host,
    rest: `${pathname}${parsed.search}${parsed.hash}`
  }
}
