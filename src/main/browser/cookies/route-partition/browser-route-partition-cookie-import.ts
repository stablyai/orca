import { browserRouteBindingRevision } from '../../routing/partitions/browser-route-partition-binding-store'
import type {
  BrowserCookieImportResult,
  BrowserSessionProfileSource
} from '../../../../shared/browser/workspaces/browser-workspace-types'
import type { BrowserCookieImportFailure } from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import { resolveCookieImportBrowser } from '../sources/resolve-cookie-import-browser'
import type { CookieImportOptions } from '../imports/cookie-import-contracts'
import type { DetectedBrowser } from '../sources/browser-cookie-source-profiles'
import { errorMessage } from '../../../../shared/errors/error-message'
import {
  isCookiePartitionClearing,
  readCookieImportPartitionGeneration
} from '../refresh/browser-cookie-import-record'
import { isBrowserCookieShuttingDown } from '../session-restore/browser-cookie-shutdown-signal'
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
 * when it can't take cookies); `currentPartition` is strictly read-only so a route that moved
 * meanwhile fails instead of re-binding or reporting another jar's success.
 */
export async function importIntoRoutePartition(
  destination: {
    peekPartition?: () => string | null
    pageOwned?: boolean
    expectedGeneration?: number
    /** Async live-identity check run after source resolution before binding a new partition. */
    isTargetLive?: () => Promise<boolean>
    /** Synchronous logical target epoch + live-route check enforced before bind, under lock, and at publication. */
    isEpochCurrent?: () => boolean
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
      isCurrent: () => boolean
      source: RouteCookieImportSource
    }
  | BrowserCookieImportFailure
> {
  if (isBrowserCookieShuttingDown()) {
    return { ok: false, reason: 'Import was canceled.' }
  }
  let preBoundPartition: string | null = null
  try {
    preBoundPartition = destination.peekPartition?.() ?? null
  } catch (error) {
    return { ok: false, reason: errorMessage(error) }
  }
  const preBoundGeneration =
    destination.expectedGeneration ??
    (preBoundPartition !== null ? readCookieImportPartitionGeneration(preBoundPartition) : null)
  if (preBoundPartition && isCookiePartitionClearing(preBoundPartition)) {
    return { ok: false, reason: 'Import was canceled.' }
  }
  const source = await resolveSource()
  if ('reason' in source) {
    return source
  }
  if (
    isBrowserCookieShuttingDown() ||
    (destination.isEpochCurrent && !destination.isEpochCurrent())
  ) {
    return { ok: false, reason: 'Import was canceled.' }
  }
  let partition: string | null = null
  for (;;) {
    if (destination.isTargetLive && !(await destination.isTargetLive())) {
      return destination.routeChanged(null)
    }
    if (
      isBrowserCookieShuttingDown() ||
      (destination.isEpochCurrent && !destination.isEpochCurrent())
    ) {
      return { ok: false, reason: 'Import was canceled.' }
    }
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
  if (preBoundPartition !== null && preBoundPartition !== boundPartition) {
    return destination.routeChanged(boundPartition)
  }
  let verifiedRevision: number | undefined
  const stillBound = (): boolean => {
    if (!destination.pageOwned && verifiedRevision === browserRouteBindingRevision()) {
      return true
    }
    try {
      if (destination.currentPartition() !== boundPartition) {
        return false
      }
      verifiedRevision = browserRouteBindingRevision()
      return true
    } catch {
      return false
    }
  }
  // Reuse the pre-source generation when the route jar was already bound (or pre-captured by caller).
  const generation =
    destination.expectedGeneration !== undefined
      ? destination.expectedGeneration
      : preBoundPartition === boundPartition && preBoundGeneration !== null
        ? preBoundGeneration
        : readCookieImportPartitionGeneration(boundPartition)
  const generationValid = (): boolean =>
    !isBrowserCookieShuttingDown() &&
    stillBound() &&
    !isBrowserRoutePartitionRetiring(boundPartition) &&
    !isCookiePartitionClearing(boundPartition) &&
    (!destination.isEpochCurrent || destination.isEpochCurrent()) &&
    readCookieImportPartitionGeneration(boundPartition) === generation

  if (!generationValid()) {
    return { ok: false, reason: 'Import was canceled.' }
  }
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
  if (!generationValid()) {
    return destination.routeChanged(null)
  }
  if (!result.ok) {
    return result
  }
  if (result.summary.importedCookies > 0) {
    const { saveSessionCookiesAfterImport } =
      await import('../session-restore/browser-session-cookie-save-now')
    if (
      !generationValid() ||
      !(await saveSessionCookiesAfterImport(boundPartition)) ||
      !generationValid()
    ) {
      return { ok: false, reason: 'Import was canceled.' }
    }
  }
  return {
    ok: true,
    result,
    partition: boundPartition,
    generation,
    source,
    isCurrent: generationValid
  }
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
