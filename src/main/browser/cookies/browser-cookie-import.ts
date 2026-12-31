import type { BrowserCookieImportResult } from '../../../shared/browser/workspaces/browser-workspace-types'
import { browserCookieImportFailure } from '../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import { cookieImportSite } from '../../../shared/browser/cookies/cookie-import-sites'
import type { DetectedBrowser } from './sources/browser-cookie-source-profiles'
import type { CookieImportOptions } from './imports/cookie-import-contracts'
import { importChromiumCookies } from './chromium/import-cookies'
import { importCookiesFromFirefox } from './sources/browser-cookie-firefox-import'
import { importCookiesFromSafari } from './sources/browser-cookie-safari-import'
import { saveSessionCookiesAfterImport } from './session-restore/browser-session-cookie-save-now'
import { isTeamBrowserCookieImportBlocked } from '../browser-team-policy'
import { isBrowserRoutePartition } from '../routing/partitions/browser-route-identity'
import { browserSessionRegistry } from '../sessions/profiles/browser-session-registry'

/** Every import from a browser lands here: it records what it wrote, or runs a refresh. */
export async function importCookiesFromBrowser(
  browser: DetectedBrowser,
  targetPartition: string,
  options: CookieImportOptions = {}
): Promise<BrowserCookieImportResult> {
  if (isTeamBrowserCookieImportBlocked()) {
    return browserCookieImportFailure('blockedByTeamPolicy')
  }
  if (browser.privacyDenied) {
    return browserCookieImportFailure('macFullDiskAccess', { browser: browser.label })
  }
  if (options.signal?.aborted) {
    return { ok: false, reason: 'Import was canceled.' }
  }
  const hasProfileLookup = typeof browserSessionRegistry.profileIdForPartition === 'function'
  const targetProfileId = browserSessionRegistry.profileIdForPartition?.(targetPartition) ?? null
  if (hasProfileLookup && targetProfileId === null && !isBrowserRoutePartition(targetPartition)) {
    return browserCookieImportFailure('profileNotFound')
  }
  try {
    await browserSessionRegistry.ensureSessionInitialized?.(targetPartition, {
      waitForCookieRestore: true
    })
  } catch (error) {
    if (
      targetProfileId !== null &&
      browserSessionRegistry.profileIdForPartition?.(targetPartition) !== targetProfileId
    ) {
      return browserCookieImportFailure('profileNotFound')
    }
    throw error
  }
  if (
    targetProfileId !== null &&
    browserSessionRegistry.profileIdForPartition?.(targetPartition) !== targetProfileId
  ) {
    return browserCookieImportFailure('profileNotFound')
  }
  if (options.signal?.aborted) {
    return { ok: false, reason: 'Import was canceled.' }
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
    ? await prepareCookieRefresh(browser, targetPartition, options.refresh)
    : null
  if (refreshPlan && 'result' in refreshPlan) {
    return refreshPlan.result
  }
  const { readCookieImportPartitionGeneration } =
    await import('./refresh/browser-cookie-import-record')
  const generation = refreshPlan
    ? refreshPlan.generation
    : readCookieImportPartitionGeneration(targetPartition)
  const isTargetProfileActive = (): boolean =>
    targetProfileId === null ||
    browserSessionRegistry.profileIdForPartition?.(targetPartition) === targetProfileId
  const baseShouldWrite = options.shouldWrite
  const effectiveOptions: CookieImportOptions = refreshPlan
    ? {
        ...options,
        refresh: undefined,
        sites: refreshPlan.targets,
        shouldWrite: () =>
          isTargetProfileActive() &&
          (!baseShouldWrite || baseShouldWrite()) &&
          readCookieImportPartitionGeneration(targetPartition) === generation
      }
    : targetProfileId !== null
      ? {
          ...options,
          shouldWrite: () => isTargetProfileActive() && (!baseShouldWrite || baseShouldWrite())
        }
      : options
  const result: BrowserCookieImportResult | null =
    refreshPlan && refreshPlan.targets.length === 0
      ? null
      : browser.family === 'firefox'
        ? await importCookiesFromFirefox(browser, targetPartition, effectiveOptions)
        : browser.family === 'safari'
          ? await importCookiesFromSafari(browser, targetPartition, effectiveOptions)
          : await importChromiumCookies(browser, targetPartition, effectiveOptions)
  if (result?.ok && result.summary.importedCookies > 0) {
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
  if (refreshPlan) {
    return finishCookieRefresh(targetPartition, refreshPlan, result)
  }
  if (result?.ok && result.summary.importedCookies > 0) {
    try {
      await recordBrowserCookieImport(
        browser,
        targetPartition,
        options,
        result.summary.domains,
        generation
      )
    } catch {
      // The import landed; losing its record only loses Refresh for it.
    }
  }
  return result ?? { ok: false, reason: 'Import did not produce a result.' }
}
