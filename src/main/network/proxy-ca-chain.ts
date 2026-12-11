import { X509Certificate } from 'node:crypto'

const MAX_CHAIN_DEPTH = 10
const MAX_PATH_ATTEMPTS = 64

export type CertificateValidityStatus = 'valid' | 'not-yet-valid' | 'expired' | 'invalid'

export function checkValidityWindow(cert: X509Certificate, now: Date): CertificateValidityStatus {
  const from = Date.parse(cert.validFrom)
  const to = Date.parse(cert.validTo)
  if (Number.isNaN(from) || Number.isNaN(to) || from > to) {
    return 'invalid'
  }
  const timestamp = now.getTime()
  if (timestamp < from) {
    return 'not-yet-valid'
  }
  return timestamp > to ? 'expired' : 'valid'
}

function signedBy(cert: X509Certificate, issuer: X509Certificate): boolean {
  try {
    return cert.checkIssued(issuer) && cert.verify(issuer.publicKey)
  } catch {
    return false
  }
}

/**
 * Leaf-first certificate path ending at a valid CA anchor in `anchors`, linked by verified
 * signatures, or null. Rejects anchors appended without a signature path and an anchor as leaf.
 * Returns the first complete path that `accept` approves.
 */
export function findProxyCaSignedPath(
  chainPem: readonly string[],
  anchors: readonly X509Certificate[],
  now: Date = new Date(),
  accept: (path: readonly X509Certificate[]) => boolean = () => true
): X509Certificate[] | null {
  if (!chainPem.length || chainPem.length > MAX_CHAIN_DEPTH || !anchors.length) {
    return null
  }
  let certs: X509Certificate[]
  try {
    certs = chainPem.map((pem) => new X509Certificate(pem))
  } catch {
    return null
  }

  const usable = anchors.filter(
    (anchor) => anchor.ca && checkValidityWindow(anchor, now) === 'valid'
  )
  const leaf = certs[0]
  if (!usable.length || !leaf || checkValidityWindow(leaf, now) !== 'valid') {
    return null
  }
  // A self-signed anchor verifies against itself; never accept it as an end-entity leaf.
  if (usable.some((anchor) => leaf.raw.equals(anchor.raw))) {
    return null
  }

  // Why: the server controls the chain, so the backtracking search is capped and signature
  // checks are memoized; without a cap, cross-signed intermediates explode combinatorially.
  const signatures = new Map<string, boolean>()
  const signs = (from: number, issuer: X509Certificate, key: string): boolean => {
    let result = signatures.get(key)
    if (result === undefined) {
      result = signedBy(certs[from]!, issuer)
      signatures.set(key, result)
    }
    return result
  }
  let attempts = 0
  const tryPath = (path: X509Certificate[]): X509Certificate[] | null =>
    attempts++ < MAX_PATH_ATTEMPTS && accept(path) ? path : null

  // A bundle can hold several certificates for one CA (renewals with different constraints),
  // so every signing anchor and intermediate is tried, as Chromium's path builder does.
  const search = (indices: number[]): X509Certificate[] | null => {
    const path = indices.map((i) => certs[i]!)
    const from = indices.at(-1)!
    for (const [a, anchor] of usable.entries()) {
      const found = signs(from, anchor, `${from}:a${a}`) && tryPath([...path, anchor])
      if (found) {
        return found
      }
    }
    for (let i = 1; i < certs.length && attempts < MAX_PATH_ATTEMPTS; i += 1) {
      const candidate = certs[i]!
      if (
        indices.includes(i) ||
        !candidate.ca ||
        checkValidityWindow(candidate, now) !== 'valid' ||
        !signs(from, candidate, `${from}:${i}`)
      ) {
        continue
      }
      if (usable.some((anchor) => candidate.raw.equals(anchor.raw))) {
        const anchored = tryPath([...path, candidate])
        if (anchored) {
          return anchored
        }
        continue
      }
      attempts += 1
      const found = search([...indices, i])
      if (found) {
        return found
      }
    }
    return null
  }
  return search([0])
}
