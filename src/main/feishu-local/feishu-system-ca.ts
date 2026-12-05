import * as tls from 'node:tls'

/** The subset of `node:tls` this module needs (newer than the declared @types). */
export type TlsCaApi = {
  getCACertificates?: (type: 'default' | 'system') => unknown
  rootCertificates?: readonly unknown[]
}

export type FeishuCaTrust = {
  /** Bundled/default roots plus the operating system's roots, de-duplicated. */
  ca: string[]
  default: number
  system: number
  total: number
}

function certificates(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  // Never inspect the PEM bodies; only usable strings leave this module.
  return value.filter(
    (certificate): certificate is string => typeof certificate === 'string' && certificate !== ''
  )
}

/**
 * Builds the merged CA list for the QR authorization lease only. The lease
 * installs it on the SDK's shared axios instance and restores the prior
 * defaults when the call settles; Node's process-wide TLS defaults never
 * change, and normal transports use explicit agents instead of the lease.
 */
export function mergeSystemCa(api: TlsCaApi = tls): FeishuCaTrust {
  const result: FeishuCaTrust = { ca: [], default: 0, system: 0, total: 0 }
  try {
    const bundled = certificates(api.rootCertificates)
    let defaults = bundled
    let system: string[] = []
    if (typeof api.getCACertificates === 'function') {
      try {
        const read = certificates(api.getCACertificates('default'))
        if (read.length > 0) {
          defaults = read
        }
      } catch {
        // Fall back to the bundled roots.
      }
      try {
        system = certificates(api.getCACertificates('system'))
      } catch {
        // The OS store may be unavailable; the bundled roots still apply.
      }
    }
    const merged = [...new Set([...defaults, ...system])]
    result.default = defaults.length
    result.system = system.length
    result.total = merged.length
    result.ca = merged
  } catch {
    result.ca = []
  }
  return result
}
