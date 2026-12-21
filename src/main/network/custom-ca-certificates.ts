import { X509Certificate } from 'node:crypto'
import { isIP } from 'node:net'
import {
  INVALID_CUSTOM_CA_CERTIFICATE_MESSAGE,
  MAX_CUSTOM_CA_CERTIFICATE_LENGTH
} from '../../shared/network/custom-ca-certificate'

const PEM_CERTIFICATE_PATTERN = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g
const MAX_CA_CERTIFICATES = 16
const MAX_CHAIN_DEPTH = 8

export function parseCustomCaCertificates(raw: string): X509Certificate[] {
  const pem = raw.trim()
  if (!pem || pem.length > MAX_CUSTOM_CA_CERTIFICATE_LENGTH) {
    throw new Error(INVALID_CUSTOM_CA_CERTIFICATE_MESSAGE)
  }
  const blocks = pem.match(PEM_CERTIFICATE_PATTERN) ?? []
  if (
    blocks.length === 0 ||
    blocks.length > MAX_CA_CERTIFICATES ||
    pem.replace(PEM_CERTIFICATE_PATTERN, '').trim() !== ''
  ) {
    throw new Error(INVALID_CUSTOM_CA_CERTIFICATE_MESSAGE)
  }
  const seen = new Set<string>()
  const certificates: X509Certificate[] = []
  for (const block of blocks) {
    let certificate: X509Certificate
    try {
      certificate = new X509Certificate(block)
    } catch {
      throw new Error(INVALID_CUSTOM_CA_CERTIFICATE_MESSAGE)
    }
    if (!seen.has(certificate.fingerprint256)) {
      seen.add(certificate.fingerprint256)
      certificates.push(certificate)
    }
  }
  return certificates
}

export function normalizeCustomCaPem(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined
  }
  if (!raw.trim()) {
    return undefined
  }
  return parseCustomCaCertificates(raw)
    .map((certificate) => certificate.toString().trim())
    .join('\n')
}

function isCertificateValidAt(certificate: X509Certificate, now: number): boolean {
  const validFrom = Date.parse(certificate.validFrom)
  const validTo = Date.parse(certificate.validTo)
  return Number.isFinite(validFrom) && Number.isFinite(validTo) && validFrom <= now && now <= validTo
}

function certificateMatchesHost(certificate: X509Certificate, hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '')
  if (!host) {
    return false
  }
  const unbracketed =
    host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  try {
    return isIP(unbracketed) !== 0
      ? certificate.checkIP(unbracketed) !== undefined
      : certificate.checkHost(host) !== undefined
  } catch {
    return false
  }
}

function isIssuedBy(certificate: X509Certificate, issuer: X509Certificate): boolean {
  try {
    return certificate.issuer === issuer.subject && certificate.verify(issuer.publicKey)
  } catch {
    return false
  }
}

export function certificateChainTrustedByCustomCas(options: {
  leafPem: string
  hostname: string
  caPem: string
  now?: Date
}): boolean {
  let leaf: X509Certificate
  let anchors: X509Certificate[]
  try {
    leaf = new X509Certificate(options.leafPem)
    anchors = parseCustomCaCertificates(options.caPem)
  } catch {
    return false
  }
  const now = (options.now ?? new Date()).getTime()
  if (
    !isCertificateValidAt(leaf, now) ||
    !certificateMatchesHost(leaf, options.hostname) ||
    anchors.some((anchor) => !isCertificateValidAt(anchor, now))
  ) {
    return false
  }
  const isAnchor = (certificate: X509Certificate): boolean =>
    anchors.some((anchor) => anchor.fingerprint256 === certificate.fingerprint256)
  const pending: Array<{ certificate: X509Certificate; depth: number }> = [
    { certificate: leaf, depth: 0 }
  ]
  const visited = new Set<string>([leaf.fingerprint256])
  while (pending.length > 0) {
    const { certificate, depth } = pending.pop()!
    if (isAnchor(certificate)) {
      return true
    }
    if (depth >= MAX_CHAIN_DEPTH) {
      continue
    }
    for (const issuer of anchors) {
      if (
        visited.has(issuer.fingerprint256) ||
        !issuer.ca ||
        !isIssuedBy(certificate, issuer)
      ) {
        continue
      }
      visited.add(issuer.fingerprint256)
      pending.push({ certificate: issuer, depth: depth + 1 })
    }
  }
  return false
}
