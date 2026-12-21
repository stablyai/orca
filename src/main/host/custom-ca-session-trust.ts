import { session, type Session } from 'electron'
import {
  certificateChainTrustedByCustomCas,
  normalizeCustomCaPem
} from '../network/custom-ca-certificates'

// Chromium verification result for net::ERR_CERT_AUTHORITY_INVALID.
const CERT_AUTHORITY_INVALID = -202
// Chromium's default verification outcome.
const USE_CHROMIUM_DEFAULT = -3

const installedSessions = new WeakSet<Session>()
const activeCertificatesByHost = new Map<string, Map<string, number>>()

function installCertificateVerifyProc(target: Session): void {
  if (installedSessions.has(target)) {
    return
  }
  installedSessions.add(target)
  target.setCertificateVerifyProc((request, callback) => {
    if (
      request.verificationResult !== CERT_AUTHORITY_INVALID ||
      typeof request.certificate?.data !== 'string'
    ) {
      callback(USE_CHROMIUM_DEFAULT)
      return
    }
    const active = activeCertificatesByHost.get(request.hostname.toLowerCase())
    if (!active || active.size === 0) {
      callback(USE_CHROMIUM_DEFAULT)
      return
    }
    const trusted = [...active.keys()].some((caPem) =>
      certificateChainTrustedByCustomCas({
        leafPem: request.certificate.data,
        hostname: request.hostname,
        caPem
      })
    )
    callback(trusted ? 0 : USE_CHROMIUM_DEFAULT)
  })
}

function hostnameForUrl(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return null
  }
}

/** Trusts a site's extra CA for this host while the returned release callback has not been called. */
export function acquireCustomCaTrust(url: string, caCertificate: string): (() => void) | null {
  let normalized: string | undefined
  try {
    normalized = normalizeCustomCaPem(caCertificate)
  } catch {
    return null
  }
  const normalizedCa = normalized
  const hostname = hostnameForUrl(url)
  if (!hostname || !normalizedCa) {
    return null
  }
  installCertificateVerifyProc(session.defaultSession)
  let certificates = activeCertificatesByHost.get(hostname)
  if (!certificates) {
    certificates = new Map()
    activeCertificatesByHost.set(hostname, certificates)
  }
  certificates.set(normalizedCa, (certificates.get(normalizedCa) ?? 0) + 1)
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    const counts = activeCertificatesByHost.get(hostname)
    if (!counts) {
      return
    }
    const remaining = (counts.get(normalizedCa) ?? 0) - 1
    if (remaining > 0) {
      counts.set(normalizedCa, remaining)
    } else {
      counts.delete(normalizedCa)
    }
    if (counts.size === 0) {
      activeCertificatesByHost.delete(hostname)
    }
  }
}
