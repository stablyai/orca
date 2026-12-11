import type { BrowserCookieImportResult } from '../../../shared/browser/workspaces/browser-workspace-types'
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
  const result =
    browser.family === 'firefox'
      ? await importCookiesFromFirefox(browser, targetPartition, options)
      : browser.family === 'safari'
        ? await importCookiesFromSafari(browser, targetPartition, options)
        : await importChromiumCookies(browser, targetPartition, options)
  if (result.ok && result.summary.importedCookies > 0 && options.saveSessionCookies !== false) {
    await saveSessionCookiesAfterImport(targetPartition)
  }
  return result
}
