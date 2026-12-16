import type { BrowserCookieImportResult } from '../../../shared/browser/workspaces/browser-workspace-types'
import { cookieImportSite } from '../../../shared/browser/cookies/cookie-import-sites'
import type { DetectedBrowser } from './sources/browser-cookie-source-profiles'
import type { CookieImportOptions } from './imports/cookie-import-contracts'
import { admitBrowserCookieImportTarget } from './imports/browser-cookie-import-admission'
import { importChromiumCookies } from './chromium/import-cookies'
import { importCookiesFromFirefox } from './sources/browser-cookie-firefox-import'
import { importCookiesFromSafari } from './sources/browser-cookie-safari-import'
import { saveSessionCookiesAfterImport } from './session-restore/browser-session-cookie-save-now'

/** Every import from a browser lands here: it records what it wrote, or runs a refresh. */
export async function importCookiesFromBrowser(
  browser: DetectedBrowser,
  targetPartition: string,
  options: CookieImportOptions = {}
): Promise<BrowserCookieImportResult> {
  if (options.signal?.aborted) {
    return { ok: false, reason: 'Import was canceled.' }
  }
  const isRefresh = Boolean(options.refresh)
  const admission = await admitBrowserCookieImportTarget(targetPartition, {
    isRefresh,
    expectedGeneration: options.expectedGeneration,
    signal: options.signal,
    shouldWrite: options.shouldWrite
  })
  if (!admission.ok) {
    return admission.result
  }
  // Capture the freshness watermark and clear epoch before snapshot acquisition so mid-import changes win.
  const startedAt = Date.now()
  const signInMemory = await import('./sign-in-import/browser-sign-in-import-memory').catch(
    () => null
  )
  const clearEpoch = signInMemory?.signInImportClearEpoch(targetPartition)
  const { prepareCookieRefresh, finishCookieRefresh, recordBrowserCookieImport } =
    await import('./refresh/browser-cookie-refresh')
  const refreshPlan = options.refresh
    ? await prepareCookieRefresh(
        browser,
        targetPartition,
        options.refresh.includeChanged,
        admission.generation
      )
    : null
  if (refreshPlan && 'result' in refreshPlan) {
    return refreshPlan.result
  }
  const preWriteInvalid = admission.revalidate({ isRefresh })
  if (preWriteInvalid) {
    return preWriteInvalid
  }
  const shouldWrite = (): boolean =>
    !options.signal?.aborted && admission.revalidate({ isRefresh }) === null
  const effectiveOptions: CookieImportOptions = refreshPlan
    ? {
        ...options,
        refresh: undefined,
        sites: refreshPlan.targets,
        shouldWrite
      }
    : {
        ...options,
        shouldWrite
      }
  const result: BrowserCookieImportResult | null =
    refreshPlan && refreshPlan.targets.length === 0
      ? null
      : browser.family === 'firefox'
        ? await importCookiesFromFirefox(browser, targetPartition, effectiveOptions)
        : browser.family === 'safari'
          ? await importCookiesFromSafari(browser, targetPartition, effectiveOptions)
          : await importChromiumCookies(browser, targetPartition, effectiveOptions)
  const postWriteInvalid = admission.revalidate({ isRefresh })
  if (postWriteInvalid) {
    return postWriteInvalid
  }
  if (result?.ok && result.summary.importedCookies > 0) {
    if (options.saveSessionCookies !== false) {
      const saved = await saveSessionCookiesAfterImport(targetPartition)
      if (!saved) {
        return { ok: false, reason: 'Import was canceled.' }
      }
    }
    const afterSaveInvalid = admission.revalidate({ isRefresh })
    if (afterSaveInvalid) {
      return afterSaveInvalid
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
  if (refreshPlan) {
    const beforeRefreshInvalid = admission.revalidate({ isRefresh: true })
    if (beforeRefreshInvalid) {
      return beforeRefreshInvalid
    }
    const refreshed = await finishCookieRefresh(targetPartition, refreshPlan, result, shouldWrite)
    const afterRefreshInvalid = admission.revalidate({ isRefresh: true })
    return afterRefreshInvalid ?? refreshed
  }
  if (result?.ok && result.summary.importedCookies > 0) {
    const beforeRecordInvalid = admission.revalidate({ isRefresh: false })
    if (beforeRecordInvalid) {
      return beforeRecordInvalid
    }
    try {
      await recordBrowserCookieImport(
        browser,
        targetPartition,
        effectiveOptions,
        result.summary.domains,
        admission.generation
      )
    } catch {
      // The import landed; losing its record only loses Refresh for it.
    }
    const afterRecordInvalid = admission.revalidate({ isRefresh: false })
    if (afterRecordInvalid) {
      return afterRecordInvalid
    }
  }
  return result ?? { ok: false, reason: 'Import did not produce a result.' }
}
