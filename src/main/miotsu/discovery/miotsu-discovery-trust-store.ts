import * as tls from 'node:tls'

let cached: string[] | undefined
let resolved = false

/**
 * Node's bundled roots plus the operating system store, so an operator-installed private CA works
 * without a per-connection trust override. An unavailable reader falls back to Node's default.
 */
export function miotsuTrustAnchors(): string[] | undefined {
  if (resolved) {
    return cached
  }
  resolved = true
  if (typeof tls.getCACertificates !== 'function') {
    return undefined
  }
  try {
    const anchors = [...tls.getCACertificates('default'), ...tls.getCACertificates('system')]
    cached = anchors.length > 0 ? [...new Set(anchors)] : undefined
  } catch {
    cached = undefined
  }
  return cached
}
