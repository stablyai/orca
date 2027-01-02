import type { BrowserCookieImportResult } from '#shared/browser/workspaces/browser-workspace-types'
import { browserCookieImportFailure } from '#shared/browser/cookies/browser-cookie-import-failure-copy'
import { cookieImportSite } from '#shared/browser/cookies/cookie-import-sites'
import type { DetectedBrowser } from './sources/browser-cookie-source-profiles'
import type { CookieImportOptions } from './imports/cookie-import-contracts'
import { importChromiumCookies } from './chromium/import-cookies'
import { importCookiesFromFirefox } from './sources/browser-cookie-firefox-import'
import { importCookiesFromSafari } from './sources/browser-cookie-safari-import'
import type * as SignInImportMemory from './sign-in-import/browser-sign-in-import-memory'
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
  const refusal = refusedCookieImport(browser, options)
  if (refusal) {
    return refusal
  }
  const hasProfileLookup = typeof browserSessionRegistry.profileIdForPartition === 'function'
  const targetProfileId = browserSessionRegistry.profileIdForPartition?.(targetPartition) ?? null
  if (hasProfileLookup && targetProfileId === null && !isBrowserRoutePartition(targetPartition)) {
    return browserCookieImportFailure('profileNotFound')
  }
  const isTargetProfileActive = (): boolean =>
    targetProfileId === null ||
    browserSessionRegistry.profileIdForPartition?.(targetPartition) === targetProfileId
  try {
    await browserSessionRegistry.ensureSessionInitialized?.(targetPartition, {
      waitForCookieRestore: true
    })
  } catch (error) {
    if (!isTargetProfileActive()) {
      return browserCookieImportFailure('profileNotFound')
    }
    throw error
  }
  if (!isTargetProfileActive()) {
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
  const baseShouldWrite = options.shouldWrite
  const mayWrite = (): boolean => isTargetProfileActive() && (!baseShouldWrite || baseShouldWrite())
  const effectiveOptions: CookieImportOptions = refreshPlan
    ? {
        ...options,
        refresh: undefined,
        sites: refreshPlan.targets,
        shouldWrite: () =>
          mayWrite() && readCookieImportPartitionGeneration(targetPartition) === generation
      }
    : targetProfileId !== null
      ? { ...options, shouldWrite: mayWrite }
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
    rememberSignIns(signInMemory, targetPartition, result.summary.domains, startedAt, clearEpoch)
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

function refusedCookieImport(
  browser: DetectedBrowser,
  options: CookieImportOptions
): BrowserCookieImportResult | null {
  if (isTeamBrowserCookieImportBlocked()) {
    return browserCookieImportFailure('blockedByTeamPolicy')
  }
  if (browser.privacyDenied) {
    return browserCookieImportFailure('macFullDiskAccess', { browser: browser.label })
  }
  return options.signal?.aborted ? { ok: false, reason: 'Import was canceled.' } : null
}

/** Notes which sites' logins are fresh, so Orca does not offer to import them again. */
function rememberSignIns(
  memory: typeof SignInImportMemory | null,
  targetPartition: string,
  domains: readonly string[],
  startedAt: number,
  clearEpoch: number | undefined
): void {
  const sites = [
    ...new Set(
      domains
        .map((domain) => cookieImportSite(domain))
        .filter((site): site is string => site !== null)
    )
  ]
  if (sites.length === 0 || !memory) {
    return
  }
  try {
    memory.recordSignInCookieImport(targetPartition, sites, startedAt, clearEpoch)
  } catch {
    // Best-effort freshness memory; never fail a completed cookie import.
  }
}
