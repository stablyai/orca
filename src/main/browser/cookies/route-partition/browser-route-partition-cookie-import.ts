import type {
  BrowserCookieImportResult,
  BrowserSessionProfileSource
} from '../../../../shared/browser/workspaces/browser-workspace-types'
import {
  browserCookieImportFailure,
  type BrowserCookieImportFailure
} from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import {
  detectInstalledBrowserByFamily,
  selectBrowserProfile
} from '../sources/browser-cookie-detection'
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
  resolveSource: () => Promise<RouteCookieImportSource | BrowserCookieImportFailure>
): Promise<
  | {
      ok: true
      result: RouteCookieImportSuccess
      partition: string
      source: RouteCookieImportSource
    }
  | BrowserCookieImportFailure
> {
  const source = await resolveSource()
  if ('reason' in source) {
    return source
  }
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
  // Saved session cookies go back first, or the next page's restore would overwrite the import.
  const { restoreBrowserRoutePartitionSessionCookies } =
    await import('../session-restore/browser-session-cookie-route-restore')
  await restoreBrowserRoutePartitionSessionCookies(partition)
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
  return { ok: true, result, partition, source }
}

/** The detected browser profile an import or listing reads, or why it can't be read. */
export async function resolveCookieImportBrowser(request: {
  browserFamily: string
  browserProfile?: string
}): Promise<DetectedBrowser | BrowserCookieImportFailure> {
  // Profile names become filesystem path segments.
  if (
    request.browserProfile &&
    (/[/\\]/.test(request.browserProfile) || request.browserProfile.includes('..'))
  ) {
    return browserCookieImportFailure('invalidBrowserProfile')
  }
  const detected = await detectInstalledBrowserByFamily(request.browserFamily)
  if (!detected) {
    return browserCookieImportFailure('browserNotFound')
  }
  if (!request.browserProfile || request.browserProfile === detected.selectedProfile) {
    return detected
  }
  const reselected = await selectBrowserProfile(detected, request.browserProfile)
  return (
    reselected ??
    browserCookieImportFailure('browserProfileDatabaseMissing', {
      profile: request.browserProfile
    })
  )
}

export async function browserCookieImportSource(request: {
  browserFamily: string
  browserProfile?: string
  detectedBrowser?: DetectedBrowser
  cookieImportOptions?: CookieImportOptions
}): Promise<RouteCookieImportSource | BrowserCookieImportFailure> {
  const browser = request.detectedBrowser ?? (await resolveCookieImportBrowser(request))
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
    badge: {
      browserFamily: browser.family,
      profileName:
        browser.profiles.find((entry) => entry.directory === browser.selectedProfile)?.name ??
        browser.selectedProfile
    }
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
