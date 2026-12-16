import type { CookieImportChanges } from './refresh/cookie-import-fingerprints'
import { runCookieImportTransaction } from './imports/cookie-import-transaction'
import type { PublishCookieRecord } from './refresh/browser-cookie-refresh'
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
  return runCookieImportTransaction(
    targetPartition,
    admission,
    {
      browserFamily: browser.family,
      profileName:
        browser.profiles.find((entry) => entry.directory === browser.selectedProfile)?.name ??
        browser.selectedProfile
    },
    async () => {
      let publish: PublishCookieRecord | undefined
      const stage = (commit: PublishCookieRecord): void => {
        publish = commit
      }
      // Capture the freshness watermark and clear epoch before snapshot acquisition so mid-import changes win.
      const startedAt = Date.now()
      const signInMemory = await import('./sign-in-import/browser-sign-in-import-memory').catch(
        () => null
      )
      const clearEpoch = signInMemory?.signInImportClearEpoch(targetPartition)
      const {
        prepareCookieRefresh,
        revalidateRefreshSites,
        finishCookieRefresh,
        stageBrowserCookieImport
      } = await import('./refresh/browser-cookie-refresh')
      const refreshPlan = options.refresh
        ? await prepareCookieRefresh(
            browser,
            targetPartition,
            options.refresh,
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
      const changes: CookieImportChanges = { written: [], removed: new Set() }
      const effectiveOptions: CookieImportOptions = {
        ...options,
        changes,
        shouldWrite,
        ...(refreshPlan
          ? {
              refresh: undefined,
              sites: refreshPlan.targets,
              refreshSites: (snapshot) =>
                revalidateRefreshSites(targetPartition, refreshPlan, snapshot)
            }
          : {}),
        finishWrite: async (imported) => {
          const invalid = admission.revalidate({ isRefresh })
          if (invalid) {
            return invalid
          }
          if (refreshPlan) {
            return finishCookieRefresh(
              targetPartition,
              refreshPlan,
              imported,
              shouldWrite,
              stage,
              changes
            )
          }
          publish = await stageBrowserCookieImport(
            browser,
            targetPartition,
            effectiveOptions,
            changes.written,
            admission.generation
          )
          return imported
        }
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
        const saveFailure = await saveSessionCookiesAfterImport(targetPartition)
        const afterSaveInvalid = admission.revalidate({ isRefresh }) ?? saveFailure
        if (afterSaveInvalid) {
          return afterSaveInvalid
        }
        const published = await publish?.()
        const afterPublishInvalid = admission.revalidate({ isRefresh })
        if (afterPublishInvalid) {
          return afterPublishInvalid
        }
        if (!published) {
          return {
            ok: false,
            reason: 'Cookies were imported, but Orca could not save the refresh source.'
          }
        }
        const keptSites = new Set(result.summary.refresh?.keptChangedSites)
        const importedSites = [
          ...new Set(
            result.summary.domains
              .map((domain) => cookieImportSite(domain))
              .filter((site): site is string => site !== null && !keptSites.has(site))
          )
        ]
        if (importedSites.length > 0 && signInMemory) {
          try {
            signInMemory.recordSignInCookieImport(
              targetPartition,
              importedSites,
              startedAt,
              clearEpoch
            )
          } catch {
            // Best-effort freshness memory; never fail a completed cookie import.
          }
        }
      }
      if (refreshPlan && (!result?.ok || result.summary.importedCookies === 0)) {
        const refreshed = await finishCookieRefresh(
          targetPartition,
          refreshPlan,
          result,
          shouldWrite,
          stage
        )
        const published = await publish?.()
        return (
          admission.revalidate({ isRefresh }) ??
          (refreshed.ok && !published
            ? { ok: false, reason: 'Orca could not save the cookie refresh record.' }
            : refreshed)
        )
      }
      return result ?? { ok: false, reason: 'Import did not produce a result.' }
    }
  )
}
