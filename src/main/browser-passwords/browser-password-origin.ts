import { getDomain } from 'tldts'
import {
  USERNAME_PICKER_PREFIX,
  type BrowserPasswordEntrySummary,
  type BrowserPasswordSuggestion
} from '../../shared/browser/passwords/browser-passwords-types'

export type BrowserPasswordMatchable = {
  origin: string
  updatedAt: number
  lastUsedAt: number | null
}

export type BrowserPasswordMatches<T> = { exact: T[]; sameSite: T[] }

function parseWebUrl(url: string): URL | null {
  // `URL.parse` avoids stack-capturing exceptions on invalid segments during CSV import.
  const parsed = URL.parse(url)
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
    return null
  }
  // WHATWG URL parsing allows commas in hostnames, which lets comma-joined addresses parse as a bogus site.
  return parsed.hostname.includes(',') ? null : parsed
}

/** `scheme://host[:port]` of an http(s) URL, as the WHATWG parser serialises it; null otherwise. */
export function toBrowserPasswordOrigin(url: string): string | null {
  return parseWebUrl(url)?.origin ?? null
}

const PASSWORD_DOMAIN_OPTIONS = { allowPrivateDomains: true, extractHostname: false } as const

function registrableDomainOfHost(hostname: string): string {
  return getDomain(hostname, PASSWORD_DOMAIN_OPTIONS) ?? hostname
}

/** eTLD+1 of the origin's host (private suffixes included); IPs and single labels are their own site. */
export function registrableDomainOf(origin: string): string | null {
  const parsed = parseWebUrl(origin)
  if (!parsed) {
    return null
  }
  return registrableDomainOfHost(parsed.hostname)
}

function compareByRecency(a: BrowserPasswordMatchable, b: BrowserPasswordMatchable): number {
  const lastUsed = (b.lastUsedAt ?? -1) - (a.lastUsedAt ?? -1)
  return lastUsed !== 0 ? lastUsed : b.updatedAt - a.updatedAt
}

/** Exact-origin matches, plus same-scheme/same-port entries on the same registrable domain. */
export function matchBrowserPasswordEntries<T extends BrowserPasswordMatchable>(
  entries: readonly T[],
  pageOrigin: string
): BrowserPasswordMatches<T> {
  const page = parseWebUrl(pageOrigin)
  const exact: T[] = []
  const sameSite: T[] = []
  if (!page) {
    return { exact, sameSite }
  }
  const pageSite = registrableDomainOfHost(page.hostname)
  for (const entry of entries) {
    const candidate = parseWebUrl(entry.origin)
    if (!candidate) {
      continue
    }
    if (candidate.origin === page.origin) {
      exact.push(entry)
    } else if (
      candidate.protocol === page.protocol &&
      candidate.port === page.port &&
      registrableDomainOfHost(candidate.hostname) === pageSite
    ) {
      sameSite.push(entry)
    }
  }
  exact.sort(compareByRecency)
  sameSite.sort(compareByRecency)
  return { exact, sameSite }
}

export function browserPasswordSuggestions(
  matches: BrowserPasswordMatches<BrowserPasswordEntrySummary>,
  fieldToken: string
): BrowserPasswordSuggestion[] {
  const pickerOnly = fieldToken.startsWith(USERNAME_PICKER_PREFIX)
  const suggestions: BrowserPasswordSuggestion[] = []
  for (const group of ['exact', 'sameSite'] as const) {
    for (const { id: entryId, username, origin } of matches[group]) {
      if (!pickerOnly || username) {
        suggestions.push({ entryId, username, origin, exactOrigin: group === 'exact' })
      }
    }
  }
  return suggestions
}
