import { parse as parseDomain } from 'tldts'
import {
  PUBLIC_SUFFIX_OPTIONS,
  cookieImportSite,
  isListedSuffix
} from '../../../../shared/browser/cookies/cookie-import-sites'
import { normalizeCookieDomain } from './cookie-domain-normalization'

export { normalizeCookieDomain, PUBLIC_SUFFIX_OPTIONS }

// Bare public suffixes name no family; preserving one would exempt all tenants.
export function registrableFamily(domain: string): string | null {
  const site = cookieImportSite(domain)
  if (site !== null) {
    return site
  }
  const host = normalizeCookieDomain(domain)
  if (!host) {
    return null
  }
  const parsed = parseDomain(host, PUBLIC_SUFFIX_OPTIONS)
  return parsed.hostname === null ? host : null
}

export function normalizeCookieImportDomain(domain: string): string | null {
  const normalized = normalizeCookieDomain(domain)
  if (!normalized) {
    return null
  }
  const parsed = parseDomain(normalized, PUBLIC_SUFFIX_OPTIONS)
  if (parsed.hostname === null) {
    return normalized.startsWith('[') && normalized.endsWith(']') ? normalized : null
  }
  if (parsed.domain === null && isListedSuffix(parsed)) {
    return null
  }
  return normalized
}
