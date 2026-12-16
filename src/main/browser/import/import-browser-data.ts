import type {
  BrowserDataImportCategoryResults,
  BrowserDataImportRequest,
  BrowserDataImportResult,
  BrowserExtensionsImportCategoryResult
} from '../../../shared/browser/import/browser-data-import-types'
import type { EncryptionKeyResult } from '../cookies/sources/chromium-encryption-key-contract'
import { browserSessionRegistry } from '../sessions/profiles/browser-session-registry'
import {
  readCookieImportPartitionGeneration,
  readCookieTargetEpoch,
  sshCookieTargetKey,
  sshHostCookieTargetKey
} from '../cookies/refresh/browser-cookie-import-record'
import { preparedLocalSshBrowserPartition } from '../routing/local-host-partitions/local-ssh-browser-partitions'
import { boundLocalSshBrowserPartition } from '../routing/local-host-partitions/local-ssh-browser-partition-bindings'
import {
  detectInstalledBrowserByFamily,
  selectBrowserProfile
} from '../cookies/sources/browser-cookie-detection'
import { isSafeBrowserProfileDirectory } from '../cookies/sources/browser-cookie-source-profiles'
import {
  importCookiesCategory,
  importHistoryCategory,
  importPasswordsCategory
} from './browser-data-import-categories'

const inFlightImports = new Set<string>()

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error)
}

async function runIsolated<T>(fn: () => Promise<T>, onError: (error: string) => T): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    return onError(errorMessage(error))
  }
}

export async function importBrowserDataFromBrowser(
  request: BrowserDataImportRequest,
  deps: {
    renderer: Electron.WebContents
    isRegisteredSshTarget: (targetId: string) => Promise<boolean>
    signal?: AbortSignal
  }
): Promise<BrowserDataImportResult> {
  const { passwords, cookies, history, extensions } = request.categories
  if (!passwords && !cookies && !history && !extensions) {
    return { ok: false, reason: 'Select at least one data category to import.' }
  }
  if (request.browserProfile && !isSafeBrowserProfileDirectory(request.browserProfile)) {
    return { ok: false, reason: 'Invalid browser profile name.' }
  }
  const targetProfile = browserSessionRegistry.getProfile(request.profileId)
  if (!targetProfile) {
    return { ok: false, reason: 'Session profile not found.' }
  }
  // Capture cookie clear generation and SSH target/host epochs at request entry before browser discovery or password import.
  let expectedPartition: string | null = targetProfile.partition
  let expectedCookieGeneration: number | undefined
  let expectedSshTargetEpoch: number | undefined
  let expectedSshHostEpoch: number | undefined
  if (cookies) {
    if (request.sshTargetId) {
      expectedSshTargetEpoch = readCookieTargetEpoch(
        sshCookieTargetKey(request.sshTargetId, request.profileId)
      )
      expectedSshHostEpoch = readCookieTargetEpoch(sshHostCookieTargetKey(request.sshTargetId))
      let existingSshPartition: string | null = null
      try {
        existingSshPartition =
          preparedLocalSshBrowserPartition(request.sshTargetId, request.profileId) ??
          boundLocalSshBrowserPartition(request.sshTargetId, request.profileId)
      } catch (error) {
        return { ok: false, reason: errorMessage(error) }
      }
      expectedPartition = existingSshPartition
      if (existingSshPartition !== null) {
        expectedCookieGeneration = readCookieImportPartitionGeneration(existingSshPartition)
      }
    } else {
      expectedCookieGeneration = readCookieImportPartitionGeneration(targetProfile.partition)
    }
  }

  const flightKey = `${request.profileId}:${request.sshTargetId ?? 'local'}`
  if (inFlightImports.has(flightKey)) {
    return { ok: false, reason: 'Another browser import is already running for this session.' }
  }
  inFlightImports.add(flightKey)

  try {
    let browser = await detectInstalledBrowserByFamily(request.browserFamily, {
      requireCookies: false
    })
    if (!browser) {
      return { ok: false, reason: 'Browser not found on this system.' }
    }
    if (request.browserProfile && request.browserProfile !== browser.selectedProfile) {
      const reselected = await selectBrowserProfile(browser, request.browserProfile, {
        requireCookies: false
      })
      if (!reselected) {
        return { ok: false, reason: `Profile "${request.browserProfile}" was not found.` }
      }
      browser = reselected
    }

    if (deps.signal?.aborted) {
      return { ok: false, reason: 'Import was canceled.' }
    }

    const profileLabel =
      browser.profiles.find((entry) => entry.directory === browser.selectedProfile)?.name ??
      browser.selectedProfile

    // Share one OS keychain lookup across passwords and cookies so macOS only prompts once.
    let sharedKeyPromise: Promise<EncryptionKeyResult | null> | null = null
    const getSharedKey =
      browser.keychainService && browser.keychainAccount
        ? (): Promise<EncryptionKeyResult | null> => {
            sharedKeyPromise ??= import('../cookies/sources/browser-cookie-key').then(
              ({ getEncryptionKey }) =>
                getEncryptionKey(browser.keychainService!, browser.keychainAccount!, browser)
            )
            return sharedKeyPromise
          }
        : undefined

    const categories: BrowserDataImportCategoryResults = {}

    const passwordsAndCookies = (async () => {
      if (passwords) {
        categories.passwords = await runIsolated(
          () => importPasswordsCategory(browser, request.profileId, getSharedKey, deps.signal),
          (error) => ({
            status: 'error',
            imported: 0,
            duplicates: 0,
            conflicts: 0,
            invalid: 0,
            undecryptable: 0,
            error
          })
        )
      }
      if (cookies) {
        categories.cookies = await runIsolated(
          () =>
            importCookiesCategory(
              browser,
              request.profileId,
              request.sshTargetId,
              deps.isRegisteredSshTarget,
              getSharedKey,
              deps.signal,
              request.sites,
              {
                expectedPartition,
                profilePartition: targetProfile.partition,
                expectedGeneration: expectedCookieGeneration,
                expectedSshTargetEpoch,
                expectedSshHostEpoch
              }
            ),
          (error) => ({ status: 'error', importedCookies: 0, skippedCookies: 0, error })
        )
      }
    })()

    const historyTask = history
      ? runIsolated(
          () => importHistoryCategory(browser, deps.signal),
          (error) => ({ status: 'error' as const, importedCount: 0, skippedCount: 0, error })
        ).then((result) => {
          categories.history = result
        })
      : Promise.resolve()

    const extensionsTask = extensions
      ? runIsolated<BrowserExtensionsImportCategoryResult>(
          async () => {
            const { importBrowserExtensionsFromProfile } =
              await import('./browser-extensions-import')
            return importBrowserExtensionsFromProfile(browser, request.profileId, {
              renderer: deps.renderer,
              signal: deps.signal,
              waitBeforePrompt: passwordsAndCookies
            })
          },
          (error) => ({
            status: 'error',
            installedCount: 0,
            alreadyInstalledCount: 0,
            installedNames: [],
            skippedItems: [],
            error
          })
        ).then((result) => {
          categories.extensions = result
        })
      : Promise.resolve()

    await Promise.all([passwordsAndCookies, historyTask, extensionsTask])

    return {
      ok: true,
      browserFamily: browser.family,
      browserLabel: browser.label,
      profileLabel,
      categories
    }
  } finally {
    inFlightImports.delete(flightKey)
  }
}
