import { browserCookieImportFailure } from '#shared/browser/cookies/browser-cookie-import-failure-copy'
import type { BrowserCookieImportResult } from '#shared/browser/workspaces/browser-workspace-types'
import { isBrowserRoutePartition } from '../../routing/partitions/browser-route-identity'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import { saveSessionCookiesAfterImport } from '../session-restore/browser-session-cookie-save-now'
import { cookieImportTarget } from '../storage/browser-cookie-session-target'
import type { ValidatedCookie } from '../sources/browser-cookie-validation'
import type { CookieImportOptions } from './cookie-import-contracts'
import { importValidatedCookies } from './import-validated-cookies'

/** Writes cookies that came as a list, from a file or a paired server, into a live jar. */
export async function importCookiesIntoPartition(
  cookies: ValidatedCookie[],
  total: number,
  targetPartition: string,
  options: Pick<
    CookieImportOptions,
    'saveSessionCookies' | 'sites' | 'protectedSlots' | 'signal'
  > = {}
): Promise<BrowserCookieImportResult> {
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
  const { saveSessionCookies, ...importOptions } = options
  const result = await importValidatedCookies(cookies, total, cookieImportTarget(targetPartition), {
    ...importOptions,
    ...(targetProfileId !== null ? { shouldWrite: isTargetProfileActive } : {})
  })
  if (result.ok && result.summary.importedCookies > 0 && saveSessionCookies !== false) {
    await saveSessionCookiesAfterImport(targetPartition)
  }
  return result
}
