import type { BrowserCookieImportResult } from '../../../shared/browser/workspaces/browser-workspace-types'
import { cookieImportSite } from '../../../shared/browser/cookies/cookie-import-sites'
import type { DetectedBrowser } from './sources/browser-cookie-source-profiles'
import type { CookieImportOptions } from './imports/cookie-import-contracts'
import { importChromiumCookies } from './chromium/import-cookies'
import { importCookiesFromFirefox } from './sources/browser-cookie-firefox-import'
import { importCookiesFromSafari } from './sources/browser-cookie-safari-import'
import { saveSessionCookiesAfterImport } from './session-restore/browser-session-cookie-save-now'

export async function importCookiesFromBrowser(
  browser: DetectedBrowser,
  targetPartition: string,
  options: CookieImportOptions = {}
): Promise<BrowserCookieImportResult> {
  if (options.signal?.aborted) {
    return { ok: false, reason: 'Import was canceled.' }
  }
  // Capture the freshness watermark and clear epoch before snapshot acquisition so mid-import changes win.
  const startedAt = Date.now()
  const signInMemory = await import('./sign-in-import/browser-sign-in-import-memory').catch(
    () => null
  )
  const clearEpoch = signInMemory?.signInImportClearEpoch(targetPartition)
  const result =
    browser.family === 'firefox'
      ? await importCookiesFromFirefox(browser, targetPartition, options)
      : browser.family === 'safari'
        ? await importCookiesFromSafari(browser, targetPartition, options)
        : await importChromiumCookies(browser, targetPartition, options)
  if (result.ok && result.summary.importedCookies > 0) {
    if (options.saveSessionCookies !== false) {
      await saveSessionCookiesAfterImport(targetPartition)
    }
    const importedSites = [
      ...new Set(
        result.summary.domains
          .map((domain) => cookieImportSite(domain))
          .filter((site): site is string => site !== null)
      )
    ]
    if (importedSites.length > 0 && signInMemory) {
      try {
        signInMemory.recordSignInCookieImport(targetPartition, importedSites, startedAt, clearEpoch)
      } catch {
        // Best-effort freshness memory; never fail a completed cookie import.
      }
    }
  }
  return result
}
