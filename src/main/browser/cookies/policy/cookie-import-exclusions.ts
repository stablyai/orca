import { normalizeCookieDomain } from './cookie-domain-normalization'

const GOOGLE_SOURCE_BOUND_COOKIE_NAMES = new Set([
  'SIDCC',
  '__Secure-1PSIDCC',
  '__Secure-3PSIDCC',
  '__Secure-STRP',
  'AEC'
])

// Only device-bound Google integrity cookies are skipped; Google session cookies remain importable.
const NON_TRANSPLANTABLE_DOMAINS: readonly string[] = []

export function isGoogleCookieDomain(domain: string): boolean {
  const normalized = normalizeCookieDomain(domain)
  return normalized === 'google.com' || normalized?.endsWith('.google.com') === true
}

export function isNonTransplantableCookieDomain(domain: string): boolean {
  if (NON_TRANSPLANTABLE_DOMAINS.length === 0) {
    return false
  }
  const normalized = normalizeCookieDomain(domain)
  if (!normalized) {
    return false
  }
  return NON_TRANSPLANTABLE_DOMAINS.some(
    (root) => normalized === root || normalized.endsWith(`.${root}`)
  )
}

export function isGoogleSourceBoundCookie(name: string, domain: string): boolean {
  return GOOGLE_SOURCE_BOUND_COOKIE_NAMES.has(name) && isGoogleCookieDomain(domain)
}
