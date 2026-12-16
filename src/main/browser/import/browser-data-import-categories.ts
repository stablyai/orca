import { isBrowserCookieShuttingDown } from '../cookies/session-restore/browser-cookie-shutdown-signal'
import type {
  BrowserCookiesImportCategoryResult,
  BrowserHistoryImportCategoryResult,
  BrowserPasswordsImportCategoryResult
} from '../../../shared/browser/import/browser-data-import-types'
import type { BrowserCookieImportResult } from '../../../shared/browser/workspaces/browser-workspace-types'
import type { EncryptionKeyResult } from '../cookies/sources/chromium-encryption-key-contract'
import { browserSessionRegistry } from '../sessions/profiles/browser-session-registry'
import {
  isCookiePartitionClearing,
  readCookieImportPartitionGeneration
} from '../cookies/refresh/browser-cookie-import-record'
import { retainLocalGoogleCookieClearTarget } from '../cookies/browser-google-cookie-clear-target'
import {
  CHROMIUM_BROWSERS,
  type DetectedBrowser
} from '../cookies/sources/browser-cookie-source-profiles'
import { translateMain } from '../../i18n/main-i18n'
import { formatBrowserDataImportCookieWarning } from './browser-data-import-warnings'

const importCanceledError = (): string =>
  translateMain('browser.import.canceled', 'Import was canceled.')

const sessionProfileNotFoundError = (): string =>
  translateMain('browser.cookieImport.errors.profileNotFound', 'Session profile not found.')

const closeBrowserFirstError = (browser: string): string =>
  translateMain('browser.import.closeBrowserFirst', 'Make sure {{browser}} is fully closed', {
    browser
  })

export async function importCookiesCategory(
  browser: DetectedBrowser,
  profileId: string,
  sshTargetId: string | undefined,
  isRegisteredSshTarget: (targetId: string) => Promise<boolean>,
  getSharedKey: (() => Promise<EncryptionKeyResult | null>) | undefined,
  signal?: AbortSignal,
  sites?: readonly string[],
  entryEpochs?: {
    expectedPartition?: string | null
    profilePartition?: string
    expectedGeneration?: number
    expectedSshTargetEpoch?: number
    expectedSshHostEpoch?: number
  }
): Promise<BrowserCookiesImportCategoryResult> {
  if (
    signal?.aborted ||
    isBrowserCookieShuttingDown() ||
    (entryEpochs?.profilePartition &&
      browserSessionRegistry.getProfile(profileId)?.partition !== entryEpochs.profilePartition)
  ) {
    return {
      status: 'error',
      importedCookies: 0,
      skippedCookies: 0,
      error: importCanceledError()
    }
  }
  const expectedGeneration = entryEpochs?.expectedGeneration
  const cookieImportOptions = {
    canReportPartitionSkippedCookies: true,
    ...(getSharedKey ? { getEncryptionKey: getSharedKey } : {}),
    ...(signal ? { signal } : {}),
    ...(sites ? { sites } : {}),
    ...(expectedGeneration !== undefined ? { expectedGeneration } : {})
  }
  let result: BrowserCookieImportResult
  if (sshTargetId) {
    const [{ importCookiesIntoSshRoutePartition }, targetRegistered] = await Promise.all([
      import('../cookies/route-partition/browser-ssh-route-cookie-import'),
      isRegisteredSshTarget(sshTargetId)
    ])
    if (signal?.aborted) {
      return {
        status: 'error',
        importedCookies: 0,
        skippedCookies: 0,
        error: importCanceledError()
      }
    }
    result = await importCookiesIntoSshRoutePartition({
      sshTargetId,
      browserProfileId: profileId,
      targetRegistered,
      expectedPartition: entryEpochs?.expectedPartition,
      expectedProfilePartition: entryEpochs?.profilePartition,
      isTargetRegistered: () => isRegisteredSshTarget(sshTargetId),
      ...(expectedGeneration !== undefined ? { expectedGeneration } : {}),
      ...(entryEpochs?.expectedSshTargetEpoch !== undefined
        ? { expectedTargetEpoch: entryEpochs.expectedSshTargetEpoch }
        : {}),
      ...(entryEpochs?.expectedSshHostEpoch !== undefined
        ? { expectedHostEpoch: entryEpochs.expectedSshHostEpoch }
        : {}),
      browserFamily: browser.family,
      browserProfile: browser.selectedProfile,
      detectedBrowser: browser,
      cookieImportOptions
    })
  } else {
    const profile = browserSessionRegistry.getProfile(profileId)
    if (!profile) {
      return {
        status: 'error',
        importedCookies: 0,
        skippedCookies: 0,
        error: sessionProfileNotFoundError()
      }
    }
    const { importCookiesFromBrowser } = await import('../cookies/browser-cookie-import')
    if (signal?.aborted) {
      return {
        status: 'error',
        importedCookies: 0,
        skippedCookies: 0,
        error: importCanceledError()
      }
    }
    const generation = expectedGeneration ?? readCookieImportPartitionGeneration(profile.partition)
    const raw = await importCookiesFromBrowser(browser, profile.partition, {
      ...cookieImportOptions,
      expectedGeneration: generation
    })
    if (raw.ok) {
      if (browserSessionRegistry.profileIdForPartition(profile.partition) !== profileId) {
        return {
          status: 'error',
          importedCookies: 0,
          skippedCookies: 0,
          error: sessionProfileNotFoundError()
        }
      }
      if (
        signal?.aborted ||
        isBrowserCookieShuttingDown() ||
        isCookiePartitionClearing(profile.partition) ||
        readCookieImportPartitionGeneration(profile.partition) !== generation
      ) {
        return {
          status: 'error',
          importedCookies: 0,
          skippedCookies: 0,
          error: importCanceledError()
        }
      }
      const profileName =
        browser.profiles.find((entry) => entry.directory === browser.selectedProfile)?.name ??
        browser.selectedProfile
      browserSessionRegistry.updateProfileSource(profileId, {
        browserFamily: browser.family,
        profileName,
        importedAt: Date.now()
      })
      result = retainLocalGoogleCookieClearTarget(raw, profile, profileId)
    } else {
      result = raw
    }
  }

  if (!result.ok) {
    const error =
      result.reasonCode === 'databaseCopyFailed' || result.reasonCode === 'importFailedTryClosing'
        ? closeBrowserFirstError(browser.label)
        : result.reason
    return {
      status: 'error',
      importedCookies: 0,
      skippedCookies: 0,
      ...(result.reasonCode ? { reasonCode: result.reasonCode } : {}),
      ...(result.reasonParams ? { reasonParams: result.reasonParams } : {}),
      ...(result.reasonDetail !== undefined ? { reasonDetail: result.reasonDetail } : {}),
      error
    }
  }

  const warning = formatBrowserDataImportCookieWarning(result)
  const failedEverything = result.summary.importedCookies === 0 && warning !== undefined
  return {
    status: failedEverything ? 'error' : warning ? 'warning' : 'success',
    importedCookies: result.summary.importedCookies,
    skippedCookies: result.summary.skippedCookies,
    ...(result.summary.writeRejectedCookies
      ? { writeRejectedCookies: result.summary.writeRejectedCookies }
      : {}),
    summary: result.summary,
    ...(failedEverything ? { error: warning } : warning ? { warning } : {}),
    ...(result.googleCookieClearTarget
      ? { googleCookieClearTarget: result.googleCookieClearTarget }
      : {})
  }
}

export async function importPasswordsCategory(
  browser: DetectedBrowser,
  profileId: string,
  getSharedKey: (() => Promise<EncryptionKeyResult | null>) | undefined,
  signal?: AbortSignal
): Promise<BrowserPasswordsImportCategoryResult> {
  const emptyCounts = { imported: 0, duplicates: 0, conflicts: 0, invalid: 0, undecryptable: 0 }
  if (signal?.aborted) {
    return { status: 'error', ...emptyCounts, error: importCanceledError() }
  }
  const chromiumDef = CHROMIUM_BROWSERS.find((entry) => entry.family === browser.family)
  if (!chromiumDef) {
    return {
      status: 'error',
      ...emptyCounts,
      error: translateMain(
        'browser.import.passwordsUnsupportedBrowser',
        "Passwords can't be imported directly from {{browser}}.",
        { browser: browser.label }
      )
    }
  }
  const [{ browserPasswordVaultFor }, { readChromiumBrowserPasswords }] = await Promise.all([
    import('../../browser-passwords/browser-password-vault-access'),
    import('../../browser-passwords/browser-password-chromium-import')
  ])
  if (signal?.aborted) {
    return { status: 'error', ...emptyCounts, error: importCanceledError() }
  }
  if (!browserSessionRegistry.getProfile(profileId)) {
    return { status: 'error', ...emptyCounts, error: sessionProfileNotFoundError() }
  }
  const vault = browserPasswordVaultFor(profileId)
  const availability = vault.availability()
  if (!availability.available) {
    return {
      status: 'error',
      ...emptyCounts,
      error:
        availability.reason ||
        translateMain('browser.import.passwordsFailed', "Passwords couldn't be imported.")
    }
  }

  const read = await readChromiumBrowserPasswords({
    browserFamily: chromiumDef.family,
    profileDirectory: browser.selectedProfile,
    ...(browser.rootPath ? { rootPath: browser.rootPath } : {}),
    ...(getSharedKey ? { getKey: getSharedKey } : {})
  })
  if (signal?.aborted) {
    return { status: 'error', ...emptyCounts, error: importCanceledError() }
  }
  if (!read.ok) {
    return {
      status: 'error',
      ...emptyCounts,
      error: read.reason === 'copy-failed' ? closeBrowserFirstError(browser.label) : read.message
    }
  }

  const imported = vault.importRows(read.rows)
  if (!imported.ok) {
    return {
      status: 'error',
      ...emptyCounts,
      undecryptable: read.undecryptable,
      error: translateMain('browser.import.passwordsFailedShort', "Passwords couldn't be imported")
    }
  }

  const { imported: importedCount, duplicates, conflicts, invalid } = imported.value
  const warning =
    read.undecryptable > 0
      ? translateMain(
          'browser.import.passwordsUndecryptableCsvHint',
          "{{count}} saved passwords couldn't be decrypted. Export a CSV from {{browser}} to import them.",
          { count: read.undecryptable, browser: browser.label }
        )
      : undefined
  const allUndecryptable = importedCount + duplicates + conflicts === 0 && read.undecryptable > 0

  return {
    status: allUndecryptable ? 'error' : warning ? 'warning' : 'success',
    imported: importedCount,
    duplicates,
    conflicts,
    invalid,
    undecryptable: read.undecryptable,
    ...(allUndecryptable ? { error: warning } : warning ? { warning } : {})
  }
}

export async function importHistoryCategory(
  browser: DetectedBrowser,
  signal?: AbortSignal
): Promise<BrowserHistoryImportCategoryResult> {
  if (signal?.aborted) {
    return { status: 'error', importedCount: 0, skippedCount: 0, error: importCanceledError() }
  }
  const { readBrowserHistory } = await import('./browser-history-import')
  if (signal?.aborted) {
    return { status: 'error', importedCount: 0, skippedCount: 0, error: importCanceledError() }
  }
  const history = await readBrowserHistory(browser)
  if (signal?.aborted) {
    return { status: 'error', importedCount: 0, skippedCount: 0, error: importCanceledError() }
  }
  return history.ok
    ? {
        status: 'success',
        importedCount: history.entries.length,
        skippedCount: history.skippedCount,
        entries: history.entries
      }
    : { status: 'error', importedCount: 0, skippedCount: 0, error: history.error }
}
