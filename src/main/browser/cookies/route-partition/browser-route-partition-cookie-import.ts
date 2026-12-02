import { session } from 'electron'
import type {
  BrowserCookieImportResult,
  BrowserCookieImportSelection,
  BrowserSessionProfileSource
} from '../../../../shared/browser/workspaces/browser-workspace-types'
import type { BrowserCookieImportFailure } from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import { resolveBrowserImportSelection } from '../sources/browser-cookie-detection'
import { importedBrowserProfileBadge } from '../sources/browser-cookie-source-profiles'
import { resolveCookieImportBrowser } from '../sources/resolve-cookie-import-browser'
import { withCookieImportSourceLock } from '../mutation/cookie-mutation-lock'
import type { CookieImportOptions } from '../imports/cookie-import-contracts'
import type { DetectedBrowser } from '../sources/browser-cookie-source-profiles'
import { errorMessage } from '../../../../shared/errors/error-message'
import {
  isBrowserRoutePartitionRetiring,
  waitForBrowserRoutePartitionRetirement
} from '../../routing/partitions/browser-route-partition-retirement-gate'

export type RouteCookieImportSource = {
  importInto: (
    partition: string,
    options?: { saveSessionCookies?: boolean }
  ) => Promise<BrowserCookieImportResult>
  /** `chromeProfile` is present only when a Local State listing proved the directory, so a refresh may re-read it. */
  badge: Omit<BrowserSessionProfileSource, 'importedAt'>
}

type RouteCookieImportSuccess = Extract<BrowserCookieImportResult, { ok: true }>

/**
 * Route partitions (SSH and This-device pages) are the page's own jar, not the profile's.
 * `bindPartition` names the jar the request was made for (null when the route is gone, throws
 * when it can't take cookies); `currentPartition` names it after the import, so a route that
 * moved meanwhile fails instead of reporting another jar's success.
 */
export async function importIntoRoutePartition(
  destination: {
    bindPartition: () => string | null
    currentPartition: () => string | null
    routeChanged: (settled: string | null) => BrowserCookieImportFailure
  },
  resolveSource: () => Promise<RouteCookieImportSource | BrowserCookieImportFailure>,
  /** Records what the jar now holds inside the same admission as the write; skipped for a zero-cookie import. */
  recordSource?: (partition: string, source: BrowserSessionProfileSource) => Promise<void>
): Promise<
  | {
      ok: true
      result: RouteCookieImportSuccess
      partition: string
      source: RouteCookieImportSource
    }
  | BrowserCookieImportFailure
> {
  let partition: string | null = null
  for (;;) {
    try {
      partition = destination.bindPartition()
    } catch (error) {
      return { ok: false, reason: errorMessage(error) }
    }
    if (partition === null) {
      return destination.routeChanged(null)
    }
    if (!isBrowserRoutePartitionRetiring(partition)) {
      break
    }
    await waitForBrowserRoutePartitionRetirement(partition)
  }
  // One admission per jar covers source validation, the saved-cookie restore, the write and the provenance.
  return withCookieImportSourceLock(session.fromPartition(partition), async () => {
    // Saved session cookies go back first, or the next page's restore would overwrite the import.
    const { restoreBrowserRoutePartitionSessionCookies } =
      await import('../session-restore/browser-session-cookie-route-restore')
    await restoreBrowserRoutePartitionSessionCookies(partition)
    const source = await resolveSource()
    if ('reason' in source) {
      return source
    }
    const result = await source.importInto(partition, { saveSessionCookies: false })
    // Check the route before saving the snapshot so a disconnect during that save does not
    // misreport cookies that already imported into this jar.
    let settled: string | null
    try {
      settled = destination.currentPartition()
    } catch {
      settled = null
    }
    if (result.ok && result.summary.importedCookies > 0) {
      const { saveSessionCookiesAfterImport } =
        await import('../session-restore/browser-session-cookie-save-now')
      await saveSessionCookiesAfterImport(partition)
      if (settled === partition) {
        // A disconnect during the post-import save keeps success, but a re-pair/switch must not badge the new jar.
        let settledAfterSave: string | null
        try {
          settledAfterSave = destination.currentPartition()
        } catch {
          settledAfterSave = null
        }
        if (settledAfterSave !== null && settledAfterSave !== partition) {
          return destination.routeChanged(settledAfterSave)
        }
      }
    }
    if (settled !== partition) {
      return destination.routeChanged(settled)
    }
    if (!result.ok) {
      return result
    }
    if (recordSource && result.summary.importedCookies > 0) {
      await recordSource(partition, { ...source.badge, importedAt: Date.now() })
    }
    return { ok: true, result, partition, source }
  })
}

export async function browserCookieImportSource(
  request: BrowserCookieImportSelection & {
    detectedBrowser?: DetectedBrowser
    cookieImportOptions?: CookieImportOptions
  },
  /** The source the destination last recorded, which alone may authorise a refresh. */
  previous?: BrowserSessionProfileSource | null
): Promise<RouteCookieImportSource | BrowserCookieImportFailure> {
  const selection = resolveBrowserImportSelection(request, previous)
  if ('reason' in selection) {
    return selection
  }
  const browser = request.detectedBrowser ?? (await resolveCookieImportBrowser(selection))
  if ('reason' in browser) {
    return browser
  }
  return {
    importInto: async (partition, options) =>
      (await import('../browser-cookie-import')).importCookiesFromBrowser(browser, partition, {
        ...request.cookieImportOptions,
        ...(options?.saveSessionCookies !== undefined
          ? { saveSessionCookies: options.saveSessionCookies }
          : {})
      }),
    badge: importedBrowserProfileBadge(browser)
  }
}

export async function cookieFileImportSource(
  pickFile: () => Promise<string | null>
): Promise<RouteCookieImportSource | BrowserCookieImportFailure> {
  const filePath = await pickFile()
  if (!filePath) {
    return { ok: false, reason: 'canceled' }
  }
  return {
    importInto: async (partition, options) =>
      (await import('../imports/import-cookie-file')).importCookiesFromFile(
        filePath,
        partition,
        options
      ),
    badge: { browserFamily: 'manual' }
  }
}
