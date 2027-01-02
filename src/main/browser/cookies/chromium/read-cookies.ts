import { access } from 'node:fs/promises'
import {
  browserCookieImportFailure,
  type BrowserCookieImportFailure
} from '#shared/browser/cookies/browser-cookie-import-failure-copy'
import {
  diag,
  getDiagLogPath,
  summarizeCookieImportError
} from '../browser-cookie-import-diagnostics'
import type { DetectedBrowser } from '../sources/browser-cookie-source-profiles'
import type { ChromiumImportContext } from './import-context'
import { prepareChromiumCookieImport } from './prepare-import'
import { scanChromiumCookieRows } from './scan-source-rows'

/** The import's read half: what it decrypted and why it left the rest, with no jar opened. */
export async function readChromiumCookies(
  browser: DetectedBrowser,
  sites: readonly string[] | undefined
): Promise<ChromiumImportContext | BrowserCookieImportFailure> {
  try {
    await access(browser.cookiesPath)
  } catch {
    return browserCookieImportFailure('databaseNotFound', { browser: browser.label })
  }
  let context: ChromiumImportContext | null = null
  try {
    const preparation = await prepareChromiumCookieImport(browser, sites ? { sites } : {})
    if ('result' in preparation) {
      return preparation.result
    }
    context = preparation.context
    return scanChromiumCookieRows(context) ?? context
  } catch (err) {
    diag(`  Chromium read failed: ${String(err)}`)
    return browserCookieImportFailure(
      'importFailedWithLog',
      { browser: browser.label, logPath: getDiagLogPath() },
      summarizeCookieImportError(err)
    )
  } finally {
    try {
      context?.sourceSnapshot.cleanup()
    } catch (err) {
      diag(`  Chromium snapshot cleanup failed: ${String(err)}`)
    }
  }
}
