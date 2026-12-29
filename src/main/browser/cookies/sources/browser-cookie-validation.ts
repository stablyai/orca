import { normalizeCookieDomain } from '../policy/cookie-domain-normalization'
import {
  readJsonCookiePartition,
  type SourcePartitionRead
} from './browser-cookie-source-partition'
import type { ImportedCookieFields } from '../browser-cookie-import-write'
import type { CookiePriority } from '../storage/cookie-store-contracts'

export type RawCookieEntry = {
  domain?: unknown
  name?: unknown
  value?: unknown
  path?: unknown
  secure?: unknown
  httpOnly?: unknown
  sameSite?: unknown
  expirationDate?: unknown
  // Seconds, -1 for a session cookie, as Puppeteer, Playwright and CDP export it.
  expires?: unknown
  hostOnly?: unknown
  session?: unknown
  priority?: unknown
  partitionKey?: unknown
  partitionKeyOpaque?: unknown
  // Playwright exports partitionKey as the top-level site string with this bit beside it.
  _crHasCrossSiteAncestor?: unknown
}

// Require each source to report partition identity instead of silently defaulting to unpartitioned.
export type ValidatedCookie = ImportedCookieFields & {
  sameSite: 'unspecified' | 'no_restriction' | 'lax' | 'strict'
  partition: SourcePartitionRead
}

// 0=None, 1=Lax, 2=Strict; Chromium -1/3 and Firefox unset 256 use unspecified.
// Firefox’s legacy unset 0 is indistinguishable from explicit None.
export function databaseSameSite(raw: number): 'unspecified' | 'no_restriction' | 'lax' | 'strict' {
  switch (raw) {
    case 0:
      return 'no_restriction'
    case 1:
      return 'lax'
    case 2:
      return 'strict'
    default:
      return 'unspecified'
  }
}

function normalizeSameSite(raw: unknown): 'unspecified' | 'no_restriction' | 'lax' | 'strict' {
  if (typeof raw === 'number') {
    return databaseSameSite(raw)
  }
  if (typeof raw !== 'string') {
    return 'unspecified'
  }
  const lower = raw.toLowerCase()
  if (lower === 'lax') {
    return 'lax'
  }
  if (lower === 'strict') {
    return 'strict'
  }
  if (lower === 'none' || lower === 'no_restriction') {
    return 'no_restriction'
  }
  return 'unspecified'
}

const MAX_NAME_PLUS_VALUE_BYTES = 4096
const EDGE_WHITESPACE = /^[ \t]|[ \t]$/

function hasControlCharOrSemicolon(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code < 0x20 || code === 0x7f || code === 0x3b) {
      return true
    }
  }
  return false
}

/** Mirrors Chromium's name/value checks for a CDP-set cookie (net/cookies/parsed_cookie.cc); UTF-8 is allowed. */
export function chromiumRejectsCookiePair(name: string, value: string): boolean {
  if (name === '' && value === '') {
    return true
  }
  if (hasControlCharOrSemicolon(name) || hasControlCharOrSemicolon(value) || name.includes('=')) {
    return true
  }
  if (EDGE_WHITESPACE.test(name) || EDGE_WHITESPACE.test(value)) {
    return true
  }
  // A nameless cookie must not pose as a prefixed one.
  if (name === '' && /^__(host|secure)-/i.test(value)) {
    return true
  }
  return Buffer.byteLength(name) + Buffer.byteLength(value) > MAX_NAME_PLUS_VALUE_BYTES
}

export function deriveUrl(domain: string, secure: boolean): string | null {
  const normalizedDomain = normalizeCookieDomain(domain)
  if (!normalizedDomain) {
    return null
  }
  const protocol = secure ? 'https' : 'http'
  try {
    const url = new URL(`${protocol}://${normalizedDomain}/`)
    return url.toString()
  } catch {
    return null
  }
}

function readExpirationDate(raw: RawCookieEntry): number | undefined {
  if (raw.session === true) {
    return undefined
  }
  if (
    typeof raw.expirationDate === 'number' &&
    Number.isFinite(raw.expirationDate) &&
    raw.expirationDate > 0
  ) {
    return raw.expirationDate
  }
  // CDP-shaped exports mark a session with -1, so 0 is the epoch and the import skips it as expired.
  if (typeof raw.expires === 'number' && Number.isFinite(raw.expires) && raw.expires >= 0) {
    return raw.expires
  }
  return undefined
}

function isCookiePriority(raw: unknown): raw is CookiePriority {
  return raw === 'Low' || raw === 'Medium' || raw === 'High'
}

export function validateCookieEntry(raw: RawCookieEntry): ValidatedCookie | null {
  if (typeof raw.domain !== 'string' || raw.domain.trim().length === 0) {
    return null
  }
  // Names keep their exact spelling; a trimmed name would import a different cookie.
  if (typeof raw.name !== 'string') {
    return null
  }
  if (typeof raw.value !== 'string') {
    return null
  }

  const trimmedDomain = raw.domain.trim()
  // Exporters that drop the leading dot still flag domain cookies with hostOnly:false.
  const domain =
    raw.hostOnly === false && !trimmedDomain.startsWith('.') ? `.${trimmedDomain}` : trimmedDomain
  const secure = raw.secure === true || raw.secure === 1
  const url = deriveUrl(domain, secure)
  if (!url) {
    return null
  }

  return {
    url,
    name: raw.name,
    value: raw.value,
    domain,
    path: typeof raw.path === 'string' ? raw.path : '/',
    secure,
    httpOnly: raw.httpOnly === true || raw.httpOnly === 1,
    sameSite: normalizeSameSite(raw.sameSite),
    expirationDate: readExpirationDate(raw),
    ...(isCookiePriority(raw.priority) ? { priority: raw.priority } : {}),
    partition: readJsonCookiePartition(
      typeof raw.partitionKey === 'string'
        ? {
            topLevelSite: raw.partitionKey,
            // Playwright treats a missing bit as cross-site when it sets the cookie back.
            hasCrossSiteAncestor: raw._crHasCrossSiteAncestor ?? true
          }
        : // A file's null means no partition; CDP replies stay strict in the shared reader.
          (raw.partitionKey ?? undefined),
      raw.partitionKeyOpaque
    )
  }
}
