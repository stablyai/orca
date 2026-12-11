import type {
  BrowserCookiesImportCategoryResult,
  BrowserHistoryImportCategoryResult,
  BrowserPasswordsImportCategoryResult
} from '../../../shared/browser/import/browser-data-import-types'
import type { BrowserCookieImportResult } from '../../../shared/browser/workspaces/browser-workspace-types'
import type { EncryptionKeyResult } from '../cookies/sources/chromium-encryption-key-contract'
import { browserSessionRegistry } from '../sessions/profiles/browser-session-registry'
import { retainLocalGoogleCookieClearTarget } from '../cookies/browser-google-cookie-clear-target'
import {
  CHROMIUM_BROWSERS,
  type DetectedBrowser
} from '../cookies/sources/browser-cookie-source-profiles'

function formatCookieWarning(
  result: Extract<BrowserCookieImportResult, { ok: true }>
): string | undefined {
  const { summary } = result
  const warnings: string[] = []
  if (summary.warning?.code === 'cookies-undecryptable') {
    if (summary.warning.reason === 'app-bound-encryption') {
      warnings.push(
        `${summary.warning.failedCookies} cookies use app-bound encryption and couldn't be decrypted.`
      )
    } else if (summary.warning.reason === 'linux-keyring-unavailable') {
      warnings.push(
        `${summary.warning.failedCookies} cookies couldn't be decrypted because the system keyring was unavailable.`
      )
    } else {
      warnings.push(
        `${summary.warning.failedCookies} cookies couldn't be decrypted. Make sure the browser is fully closed.`
      )
    }
  }
  if (summary.partitionSkippedCookies && summary.partitionSkippedCookies > 0) {
    warnings.push(
      `${summary.partitionSkippedCookies} cookies had unreadable site partitions and were skipped.`
    )
  }
  if (summary.writeRejectedCookies && summary.writeRejectedCookies > 0) {
    warnings.push(`${summary.writeRejectedCookies} cookies couldn't be written to the session.`)
  }
  return warnings.length > 0 ? warnings.join(' ') : undefined
}

export async function importCookiesCategory(
  browser: DetectedBrowser,
  profileId: string,
  sshTargetId: string | undefined,
  isRegisteredSshTarget: (targetId: string) => Promise<boolean>,
  getSharedKey: (() => Promise<EncryptionKeyResult | null>) | undefined,
  signal?: AbortSignal
): Promise<BrowserCookiesImportCategoryResult> {
  if (signal?.aborted) {
    return { status: 'error', importedCookies: 0, skippedCookies: 0, error: 'Import was canceled.' }
  }
  const cookieImportOptions = {
    canReportPartitionSkippedCookies: true,
    ...(getSharedKey ? { getEncryptionKey: getSharedKey } : {}),
    ...(signal ? { signal } : {})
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
        error: 'Import was canceled.'
      }
    }
    result = await importCookiesIntoSshRoutePartition({
      sshTargetId,
      browserProfileId: profileId,
      targetRegistered,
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
        error: 'Session profile not found.'
      }
    }
    const { importCookiesFromBrowser } = await import('../cookies/browser-cookie-import')
    if (signal?.aborted) {
      return {
        status: 'error',
        importedCookies: 0,
        skippedCookies: 0,
        error: 'Import was canceled.'
      }
    }
    const raw = await importCookiesFromBrowser(browser, profile.partition, cookieImportOptions)
    if (raw.ok) {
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
        ? `Make sure ${browser.label} is fully closed`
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

  const warning = formatCookieWarning(result)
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
    return { status: 'error', ...emptyCounts, error: 'Import was canceled.' }
  }
  const chromiumDef = CHROMIUM_BROWSERS.find((entry) => entry.family === browser.family)
  if (!chromiumDef) {
    return {
      status: 'error',
      ...emptyCounts,
      error: `Passwords can't be imported directly from ${browser.label}.`
    }
  }
  const [{ browserPasswordVaultFor }, { readChromiumBrowserPasswords }] = await Promise.all([
    import('../../browser-passwords/browser-password-vault-access'),
    import('../../browser-passwords/browser-password-chromium-import')
  ])
  if (signal?.aborted) {
    return { status: 'error', ...emptyCounts, error: 'Import was canceled.' }
  }
  if (!browserSessionRegistry.getProfile(profileId)) {
    return { status: 'error', ...emptyCounts, error: 'Session profile not found.' }
  }
  const vault = browserPasswordVaultFor(profileId)
  const availability = vault.availability()
  if (!availability.available) {
    return {
      status: 'error',
      ...emptyCounts,
      error: availability.reason || "Passwords couldn't be imported."
    }
  }

  const read = await readChromiumBrowserPasswords({
    browserFamily: chromiumDef.family,
    profileDirectory: browser.selectedProfile,
    ...(browser.rootPath ? { rootPath: browser.rootPath } : {}),
    ...(getSharedKey ? { getKey: getSharedKey } : {})
  })
  if (signal?.aborted) {
    return { status: 'error', ...emptyCounts, error: 'Import was canceled.' }
  }
  if (!read.ok) {
    return {
      status: 'error',
      ...emptyCounts,
      error:
        read.reason === 'copy-failed' ? `Make sure ${browser.label} is fully closed` : read.message
    }
  }

  const imported = vault.importRows(read.rows)
  if (!imported.ok) {
    return {
      status: 'error',
      ...emptyCounts,
      undecryptable: read.undecryptable,
      error: "Passwords couldn't be imported"
    }
  }

  const { imported: importedCount, duplicates, conflicts, invalid } = imported.value
  const warning =
    read.undecryptable > 0
      ? `${read.undecryptable} saved passwords couldn't be decrypted. Export a CSV from ${browser.label} to import them.`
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
    return { status: 'error', importedCount: 0, skippedCount: 0, error: 'Import was canceled.' }
  }
  const { readBrowserHistory } = await import('./browser-history-import')
  if (signal?.aborted) {
    return { status: 'error', importedCount: 0, skippedCount: 0, error: 'Import was canceled.' }
  }
  const history = await readBrowserHistory(browser)
  if (signal?.aborted) {
    return { status: 'error', importedCount: 0, skippedCount: 0, error: 'Import was canceled.' }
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
