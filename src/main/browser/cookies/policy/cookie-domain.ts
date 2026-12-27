import { parse as parseDomain } from 'tldts'
import {
  PUBLIC_SUFFIX_OPTIONS,
  isListedSuffix
} from '../../../../shared/browser/cookies/cookie-import-sites'
import { normalizeCookieDomain } from './cookie-domain-normalization'

export { normalizeCookieDomain, PUBLIC_SUFFIX_OPTIONS }

// Bare public suffixes name no family; preserving one would exempt all tenants.
export function registrableFamily(domain: string): string | null {
  const host = normalizeCookieDomain(domain)
  if (!host) {
    return null
  }
  const parsed = parseDomain(host, PUBLIC_SUFFIX_OPTIONS)
  if (parsed.isIp === true || parsed.hostname === null) {
    return host
  }
  if (parsed.domain === null) {
    return isListedSuffix(parsed) ? null : host
  }
  return parsed.domain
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
