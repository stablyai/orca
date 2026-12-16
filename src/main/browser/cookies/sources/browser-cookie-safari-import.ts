import { readFileSync } from 'node:fs'
import { browserCookieImportFailure } from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import type { BrowserCookieImportResult } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { decodeSafariBinaryCookies } from './browser-cookie-safari-parser'
import { importValidatedCookies } from '../imports/import-validated-cookies'
import { cookieImportSiteFilter } from '../policy/cookie-import-site-filter'
import { cookieImportTarget } from '../storage/browser-cookie-session-target'
import type { DetectedBrowser } from './browser-cookie-source-profiles'
import type { CookieImportOptions } from '../imports/cookie-import-contracts'
import { diag } from '../browser-cookie-import-diagnostics'
import { isMacPrivacyDenial } from './browser-cookie-macos-privacy-denial'

export async function importCookiesFromSafari(
  browser: DetectedBrowser,
  targetPartition: string,
  options: CookieImportOptions = {}
): Promise<BrowserCookieImportResult> {
  diag(`importCookiesFromSafari: partition="${targetPartition}"`)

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
    const inSites = cookieImportSiteFilter(options.sites)
    const scoped = inSites ? cookies.filter((c) => inSites(c.domain)) : cookies
    if (options.sites && scoped.length === 0) {
      return browserCookieImportFailure('noCookiesForSites', { sites: options.sites.join(', ') })
    }
    const now = Math.floor(Date.now() / 1000)
    const valid = scoped.filter((c) => !c.expirationDate || c.expirationDate > now)

    if (valid.length === 0) {
      return browserCookieImportFailure('allCookiesExpired', { browser: 'Safari' })
    }

    return await importValidatedCookies(
      valid,
      scoped.length,
      cookieImportTarget(targetPartition),
      options
    )
  } catch (err) {
    diag(`  Safari import failed: ${String(err)}`)
    return browserCookieImportFailure('importFailed', { browser: 'Safari' })
  }
}
