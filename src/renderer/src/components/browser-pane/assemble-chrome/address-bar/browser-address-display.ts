import { isEligibleLocalCertificateHost } from '../../../../../../shared/browser/navigation/browser-url'

export type UnfocusedBrowserAddressParts = {
  host: string
  rest: string
}

/**
 * Format an unfocused address bar URL by hiding `https://` always and `http://` only on loopback hosts
 * (`localhost`, `127.0.0.0/8`, `[::1]`) so insecure public `http://` pages stay visually distinct.
 * Returns null for empty values, non-loopback `http://`, other schemes (`file:`, `data:`, `about:`, `chrome:`),
 * credentialed URLs, or drafts with surrounding whitespace.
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
  if (!parsed.host || parsed.username || parsed.password) {
    return null
  }
  if (parsed.protocol === 'http:') {
    if (!isEligibleLocalCertificateHost(parsed.hostname)) {
      return null
    }
  } else if (parsed.protocol !== 'https:') {
    return null
  }
  const pathname = parsed.pathname === '/' ? '' : parsed.pathname
  return {
    host: parsed.host,
    rest: `${pathname}${parsed.search}${parsed.hash}`
  }
}
