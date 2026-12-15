import { session } from 'electron'
import { browserCookieImportFailure } from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import type { BrowserCookieImportResult } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { isBrowserRoutePartition } from '../../routing/partitions/browser-route-identity'
import { isBrowserRoutePartitionRetiring } from '../../routing/partitions/browser-route-partition-retirement-gate'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import { isCookieSessionRetired } from '../mutation/cookie-mutation-lock'
import { readCookieImportPartitionGeneration } from '../refresh/browser-cookie-import-record'

export type CookieImportAdmission =
  | { ok: false; result: BrowserCookieImportResult }
  | {
      ok: true
      targetProfileId: string | null
      generation: number
      /** Returns null while the target profile, route, signal, and import generation remain valid; otherwise the refusal. */
      revalidate: (options?: { isRefresh?: boolean }) => BrowserCookieImportResult | null
    }

/**
 * Validates the target partition, captures (or adopts a pre-captured) import generation before awaiting cookie restoration,
 * and returns a revalidation callback to check under the cookie mutation lock and before publishing metadata.
 */
export async function admitBrowserCookieImportTarget(
  targetPartition: string,
  options: { isRefresh?: boolean; expectedGeneration?: number; signal?: AbortSignal } = {}
): Promise<CookieImportAdmission> {
  if (options.signal?.aborted) {
    return { ok: false, result: { ok: false, reason: 'Import was canceled.' } }
  }
  const isRoute = isBrowserRoutePartition(targetPartition)
  const targetProfileId = browserSessionRegistry.profileIdForPartition(targetPartition)
  if (targetProfileId === null && !isRoute) {
    return { ok: false, result: browserCookieImportFailure('profileNotFound') }
  }
  const generation =
    options.expectedGeneration ?? readCookieImportPartitionGeneration(targetPartition)
  const revalidate = (recheck?: { isRefresh?: boolean }): BrowserCookieImportResult | null => {
    if (options.signal?.aborted) {
      return { ok: false, reason: 'Import was canceled.' }
    }
    if (
      targetProfileId !== null &&
      browserSessionRegistry.profileIdForPartition(targetPartition) !== targetProfileId
    ) {
      return browserCookieImportFailure('profileNotFound')
    }
    if (isRoute && isBrowserRoutePartitionRetiring(targetPartition)) {
      return { ok: false, reason: 'Import was canceled.' }
    }
    if (isCookieSessionRetired(session.fromPartition(targetPartition))) {
      return browserCookieImportFailure('profileNotFound')
    }
    if (readCookieImportPartitionGeneration(targetPartition) !== generation) {
      return (recheck?.isRefresh ?? options.isRefresh)
        ? browserCookieImportFailure('noRefreshSource')
        : { ok: false, reason: 'Import was canceled.' }
    }
    return null
  }
  const preInitInvalid = revalidate()
  if (preInitInvalid) {
    return { ok: false, result: preInitInvalid }
  }
  try {
    await browserSessionRegistry.ensureSessionInitialized(targetPartition, {
      readiness: 'cookies'
    })
  } catch (error) {
    const invalid = revalidate()
    if (invalid) {
      return { ok: false, result: invalid }
    }
    throw error
  }
  const invalid = revalidate()
  if (invalid) {
    return { ok: false, result: invalid }
  }
  return { ok: true, targetProfileId, generation, revalidate }
}
