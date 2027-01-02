import { readFileSync } from 'node:fs'
import {
  browserCookieImportFailure,
  type BrowserCookieImportFailure
} from '#shared/browser/cookies/browser-cookie-import-failure-copy'
import type { BrowserCookieImportResult } from '#shared/browser/workspaces/browser-workspace-types'
import { decodeSafariBinaryCookies } from './browser-cookie-safari-parser'
import { importValidatedCookies } from '../imports/import-validated-cookies'
import { cookieImportSiteFilter } from '../policy/cookie-import-site-filter'
import { cookieImportTarget } from '../storage/browser-cookie-session-target'
import type { DetectedBrowser } from './browser-cookie-source-profiles'
import type { CookieImportOptions, SourceCookieRead } from '../imports/cookie-import-contracts'
import { diag } from '../browser-cookie-import-diagnostics'
import { isMacPrivacyDenial } from './browser-cookie-macos-privacy-denial'

export async function importCookiesFromSafari(
  browser: DetectedBrowser,
  targetPartition: string,
  options: CookieImportOptions = {}
): Promise<BrowserCookieImportResult> {
  const read = readSafariCookies(browser, options.sites)
  if ('reason' in read) {
    return read
  }
  try {
    return await importValidatedCookies(
      read.cookies,
      read.total,
      cookieImportTarget(targetPartition),
      options
    )
  } catch (err) {
    diag(`  Safari import failed: ${String(err)}`)
    return browserCookieImportFailure('importFailed', { browser: 'Safari' })
  }
}

export function readSafariCookies(
  browser: DetectedBrowser,
  sites: readonly string[] | undefined
): SourceCookieRead | BrowserCookieImportFailure {
  let data: Buffer
  try {
    data = readFileSync(browser.cookiesPath)
  } catch (err) {
    diag(`  Safari read failed: ${String(err)}`)
    if (isMacPrivacyDenial(err)) {
      return browserCookieImportFailure('safariFullDiskAccess')
    }
    return browserCookieImportFailure('readFailed', { browser: 'Safari' })
  }

  try {
    const cookies = decodeSafariBinaryCookies(data)
    diag(`  Safari source has ${cookies.length} cookies`)

    if (cookies.length === 0) {
      return browserCookieImportFailure('noCookies', { browser: 'Safari' })
    }

    // Other sites' cookies, expired or not, are neither imported nor counted as skipped.
    const inSites = cookieImportSiteFilter(sites)
    const scoped = inSites ? cookies.filter((c) => inSites(c.domain)) : cookies
    if (sites && scoped.length === 0) {
      return browserCookieImportFailure('noCookiesForSites', { sites: sites.join(', ') })
    }
    const now = Math.floor(Date.now() / 1000)
    const valid = scoped.filter((c) => !c.expirationDate || c.expirationDate > now)

    if (valid.length === 0) {
      return browserCookieImportFailure('allCookiesExpired', { browser: 'Safari' })
    }

    return { cookies: valid, total: scoped.length }
  } catch (err) {
    diag(`  Safari read failed: ${String(err)}`)
    return browserCookieImportFailure('importFailed', { browser: 'Safari' })
  }
}
