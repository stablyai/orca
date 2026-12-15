import type {
  BrowserCookieImportResult,
  BrowserSessionProfileSource
} from '../../../../shared/browser/workspaces/browser-workspace-types'
import type { BrowserCookieImportFailure } from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import { resolveCookieImportBrowser } from '../sources/resolve-cookie-import-browser'
import type { CookieImportOptions } from '../imports/cookie-import-contracts'
import type { DetectedBrowser } from '../sources/browser-cookie-source-profiles'
import { errorMessage } from '../../../../shared/errors/error-message'
import { readCookieImportPartitionGeneration } from '../refresh/browser-cookie-import-record'
import {
  isBrowserRoutePartitionRetiring,
  waitForBrowserRoutePartitionRetirement
} from '../../routing/partitions/browser-route-partition-retirement-gate'

export type RouteCookieImportSource = {
  importInto: (
    partition: string,
    options?: {
      saveSessionCookies?: boolean
      expectedGeneration?: number
      shouldWrite?: () => boolean
    }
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
    peekPartition?: () => string | null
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
      generation: number
      source: RouteCookieImportSource
    }
  | BrowserCookieImportFailure
> {
  let preBoundPartition: string | null = null
  try {
    preBoundPartition = destination.peekPartition?.() ?? null
  } catch {
    preBoundPartition = null
  }
  const preBoundGeneration =
    preBoundPartition !== null ? readCookieImportPartitionGeneration(preBoundPartition) : null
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
  const boundPartition = partition
  // Reuse the pre-source generation when the route jar was already bound so a clear during picking wins.
  const generation =
    preBoundPartition === boundPartition && preBoundGeneration !== null
      ? preBoundGeneration
      : readCookieImportPartitionGeneration(boundPartition)
  const generationValid = (): boolean =>
    !isBrowserRoutePartitionRetiring(boundPartition) &&
    readCookieImportPartitionGeneration(boundPartition) === generation

  // Saved session cookies go back first, or the next page's restore would overwrite the import.
  const { restoreBrowserRoutePartitionSessionCookies } =
    await import('../session-restore/browser-session-cookie-route-restore')
  await restoreBrowserRoutePartitionSessionCookies(boundPartition)
  if (!generationValid()) {
    return { ok: false, reason: 'Import was canceled.' }
  }
  const result = await source.importInto(boundPartition, {
    saveSessionCookies: false,
    expectedGeneration: generation,
    shouldWrite: generationValid
  })
  // Check the route before saving the snapshot so a disconnect during that save does not
  // misreport cookies that already imported into this jar.
  let settled: string | null
  try {
    settled = destination.currentPartition()
  } catch {
    settled = null
  }
  if (!generationValid()) {
    return { ok: false, reason: 'Import was canceled.' }
  }
  if (result.ok && result.summary.importedCookies > 0) {
    const { saveSessionCookiesAfterImport } =
      await import('../session-restore/browser-session-cookie-save-now')
    await saveSessionCookiesAfterImport(boundPartition)
    if (!generationValid()) {
      return { ok: false, reason: 'Import was canceled.' }
    }
    if (settled === boundPartition) {
      // A disconnect during the post-import save keeps success, but a re-pair/switch must not badge the new jar.
      let settledAfterSave: string | null
      try {
        settledAfterSave = destination.currentPartition()
      } catch {
        settledAfterSave = null
      }
      if (settledAfterSave !== null && settledAfterSave !== boundPartition) {
        return destination.routeChanged(settledAfterSave)
      }
    }
  }
  if (settled !== boundPartition) {
    return destination.routeChanged(settled)
  }
  if (!result.ok) {
    return result
  }
  return { ok: true, result, partition: boundPartition, generation, source }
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
    importInto: async (partition, options) => {
      const baseShouldWrite = request.cookieImportOptions?.shouldWrite
      const combinedShouldWrite =
        options?.shouldWrite || baseShouldWrite
          ? () =>
              (!options?.shouldWrite || options.shouldWrite()) &&
              (!baseShouldWrite || baseShouldWrite())
          : undefined
      return (await import('../browser-cookie-import')).importCookiesFromBrowser(
        browser,
        partition,
        {
          ...request.cookieImportOptions,
          ...(options?.saveSessionCookies !== undefined
            ? { saveSessionCookies: options.saveSessionCookies }
            : {}),
          ...(options?.expectedGeneration !== undefined
            ? { expectedGeneration: options.expectedGeneration }
            : {}),
          ...(combinedShouldWrite ? { shouldWrite: combinedShouldWrite } : {})
        }
      )
    },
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
