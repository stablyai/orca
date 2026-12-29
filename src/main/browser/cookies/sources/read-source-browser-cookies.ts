import type {
  BrowserSourceCookie,
  BrowserSourceCookieSlot,
  BrowserSourceCookiesResult
} from '#shared/browser/cookies/browser-source-cookies'
import type { BrowserCookieImportFailure } from '#shared/browser/cookies/browser-cookie-import-failure-copy'
import { parseCookieImportSites } from '#shared/browser/cookies/cookie-import-sites'
import type { BrowserCookieImportSummary } from '#shared/browser/workspaces/browser-workspace-types'
import type { ProtectedCookieSlot } from '../browser-cookie-coordinate'
import {
  planImportWrites,
  type ImportWriteSkip,
  type PlannableCookie
} from '../browser-cookie-import-write'
import { summarizePartitionSkips } from '../browser-cookie-partition-summary'
import type { DecryptedCookie } from '../chromium/import-context'
import { readChromiumCookies } from '../chromium/read-cookies'
import {
  isGoogleSourceBoundCookie,
  isNonTransplantableCookieDomain
} from '../policy/cookie-import-exclusions'
import { readFirefoxCookies } from './browser-cookie-firefox-import'
import { readSafariCookies } from './browser-cookie-safari-import'
import type { DetectedBrowser } from './browser-cookie-source-profiles'
import { resolveCookieImportBrowser } from './resolve-cookie-import-browser'

type SourceRead = {
  cookies: readonly DecryptedCookie[]
  total: number
  undecryptable?: readonly ProtectedCookieSlot[]
  partitionSkips?: readonly ImportWriteSkip<PlannableCookie>[]
  warning?: BrowserCookieImportSummary['warning']
}

/**
 * Reads one of this machine's browsers for a paired desktop, which writes the cookies into its own
 * jar. Cookies no jar would take are left out here, so their values never leave this machine.
 */
export async function readSourceBrowserCookies(request: {
  browserFamily: string
  browserProfile?: string
  sites?: readonly string[]
}): Promise<BrowserSourceCookiesResult> {
  const parsed = parseCookieImportSites(request.sites)
  if (!parsed.ok) {
    return { ok: false, reason: parsed.reason }
  }
  const browser = await resolveCookieImportBrowser(request)
  if ('reason' in browser) {
    return browser
  }
  const read = await readCookies(browser, parsed.sites)
  if ('reason' in read) {
    return read
  }
  const { writes, skips } = planImportWrites(
    read.cookies.filter(
      ({ name, domain }) =>
        !isGoogleSourceBoundCookie(name, domain) && !isNonTransplantableCookieDomain(domain)
    )
  )
  return {
    ok: true,
    cookies: writes.map(sourceCookie),
    undecryptable: (read.undecryptable ?? []).map(sourceCookieSlot),
    totalCookies: read.total,
    leftOut: {
      ...summarizePartitionSkips([...(read.partitionSkips ?? []), ...skips]),
      ...(read.warning ? { warning: read.warning } : {})
    },
    source: {
      browserFamily: browser.family,
      profileName:
        browser.profiles.find((entry) => entry.directory === browser.selectedProfile)?.name ??
        browser.selectedProfile
    }
  }
}

async function readCookies(
  browser: DetectedBrowser,
  sites: readonly string[] | undefined
): Promise<SourceRead | BrowserCookieImportFailure> {
  if (browser.family === 'firefox') {
    return readFirefoxCookies(browser, sites)
  }
  if (browser.family === 'safari') {
    return readSafariCookies(browser, sites)
  }
  const read = await readChromiumCookies(browser, sites)
  return 'reason' in read
    ? read
    : {
        cookies: read.decryptedCookies,
        total: read.sourceRows.length,
        undecryptable: read.protectedSlots,
        partitionSkips: read.nativePlan.skips,
        warning: read.undecryptableWarning
      }
}

function sourceCookieSlot({
  name,
  domain,
  path,
  partition
}: ProtectedCookieSlot): BrowserSourceCookieSlot {
  return {
    name,
    domain,
    path,
    ...(partition.status === 'partitioned' ? { partitionKey: partition.partitionKey } : {})
  }
}

function sourceCookie(cookie: DecryptedCookie): BrowserSourceCookie {
  return {
    ...sourceCookieSlot(cookie),
    value: cookie.value,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite: cookie.sameSite,
    ...(cookie.expirationDate === undefined ? {} : { expirationDate: cookie.expirationDate }),
    ...(cookie.priority ? { priority: cookie.priority } : {})
  }
}
