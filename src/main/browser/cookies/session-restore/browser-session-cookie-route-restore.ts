import { dismissRouteCookieNotices } from '../client-route/browser-route-cookie-notices'
import { CookieRestoreFailure } from '../../../../shared/browser/cookies/browser-route-cookie-recovery'
import { isBrowserRoutePartition } from '../../routing/partitions/browser-route-identity'
import {
  waitForBrowserRoutePartitionRetirement,
  isBrowserRoutePartitionRetiring
} from '../../routing/partitions/browser-route-partition-retirement-gate'
import {
  awaitBoundedCookieRestoreOrThrow,
  COOKIE_RESTORE_INCOMPLETE_ERROR,
  createRetainedBoundedWait,
  formatCookieRestoreUnreadError,
  isCookieRestoreRecoverableByClearError,
  type RetainedBoundedWait
} from '../../sessions/profiles/browser-session-lazy-init-state'
import { isCookiePartitionClearing } from '../refresh/browser-cookie-import-record'
import {
  removeSessionCookieSnapshot,
  routeSnapshotPath,
  snapshotPath
} from './browser-session-cookie-snapshot-file'
import { retireSessionCookieSnapshot } from './browser-session-cookie-tracker'

type RouteRestoreEntry = {
  run: Promise<void>
  cancelled: boolean
}

const retiredRouteSnapshots = new Set<string>()
const routeRestores = new Map<string, RouteRestoreEntry>()
const settledRouteRestores = new Set<string>()
const routeRestoreNavWaits = new Map<string, RetainedBoundedWait<Promise<void>>>()

/**
 * Returns the canonical restore operation for a route partition, caching it synchronously before
 * any await (including retirement wait) so concurrent callers and bounded waits share exact identity.
 */
function ensureCanonicalRouteRestore(partition: string): Promise<void> {
  const filePath = routeSnapshotPath(partition)
  const existing = routeRestores.get(filePath)
  if (retiredRouteSnapshots.has(filePath) && !isBrowserRoutePartitionRetiring(partition)) {
    return Promise.resolve()
  }
  if (isCookiePartitionClearing(partition)) {
    return Promise.reject(new Error('browser_session_cookie_clear_in_progress'))
  }
  if (existing && !existing.cancelled) {
    return existing.run
  }
  if (isBrowserRoutePartitionCookiesReady(partition)) {
    return Promise.resolve()
  }
  settledRouteRestores.delete(filePath)
  const entry: RouteRestoreEntry = {
    cancelled: false,
    run: Promise.resolve()
  }
  const run = (async () => {
    await waitForBrowserRoutePartitionRetirement(partition)
    if (entry.cancelled) {
      throw new Error('browser_session_cookie_restore_aborted')
    }
    if (isCookiePartitionClearing(partition)) {
      throw new Error('browser_session_cookie_clear_in_progress')
    }
    const [{ restoreSnapshotTargets }, saveNow] = await Promise.all([
      import('./browser-session-cookie-restore'),
      import('./browser-session-cookie-save-now')
    ])
    if (entry.cancelled || isCookiePartitionClearing(partition)) {
      throw new Error('browser_session_cookie_clear_in_progress')
    }
    await restoreSnapshotTargets([{ label: 'route partition', filePath, partition }])
    if (entry.cancelled) {
      throw new Error('browser_session_cookie_restore_aborted')
    }
    const detail = saveNow.readSessionCookieRestoreDetail(partition)
    if (detail.outcome === 'unread') {
      throw new CookieRestoreFailure(
        formatCookieRestoreUnreadError(detail.unreadReason),
        detail.recoveryId
      )
    }
    if (detail.outcome === 'incomplete') {
      throw new CookieRestoreFailure(COOKIE_RESTORE_INCOMPLETE_ERROR, detail.recoveryId)
    }
    if (detail.outcome === 'aborted') {
      throw new Error('browser_session_cookie_restore_aborted')
    }
  })()
  entry.run = run
  routeRestores.set(filePath, entry)
  void run.then(
    () => {
      if (routeRestores.get(filePath) === entry && !entry.cancelled) {
        routeRestores.delete(filePath)
        settledRouteRestores.add(filePath)
        dismissRouteCookieNotices(partition)
        if (routeRestoreNavWaits.get(filePath)?.work === run) {
          routeRestoreNavWaits.delete(filePath)
        }
      }
    },
    () => {
      if (routeRestores.get(filePath) === entry) {
        routeRestores.delete(filePath)
        settledRouteRestores.delete(filePath)
        if (routeRestoreNavWaits.get(filePath)?.work === run) {
          routeRestoreNavWaits.delete(filePath)
        }
      }
    }
  )
  return run
}

/**
 * SSH and This-device pages open their route partition on demand, so its saved session cookies
 * go back before its first page loads. Failed restores are evicted so later retries recover.
 */
export function restoreBrowserRoutePartitionSessionCookies(
  partition: string,
  options: { allowUnreadSnapshot?: boolean } = {}
): Promise<void> {
  const run = ensureCanonicalRouteRestore(partition)
  if (!options.allowUnreadSnapshot) {
    return run
  }
  return run.catch((error: unknown) => {
    if (isCookieRestoreRecoverableByClearError(error)) {
      return
    }
    throw error
  })
}

export function isBrowserRoutePartitionCookiesReady(partition: string): boolean {
  return (
    isBrowserRoutePartition(partition) &&
    !isBrowserRoutePartitionRetiring(partition) &&
    !isCookiePartitionClearing(partition) &&
    settledRouteRestores.has(routeSnapshotPath(partition))
  )
}

/** Bounded retryable cookie-restore gate for route navigation and extension startup. */
export function whenBrowserRoutePartitionCookiesReady(
  partition: string,
  options: { retryWait?: boolean } = {}
): Promise<void> {
  const filePath = routeSnapshotPath(partition)
  if (isBrowserRoutePartitionCookiesReady(partition)) {
    return Promise.resolve()
  }
  const run = ensureCanonicalRouteRestore(partition)
  const existing = routeRestoreNavWaits.get(filePath)
  if (existing && existing.work === run && (!options.retryWait || !existing.settled)) {
    return existing.wait
  }
  const entry = createRetainedBoundedWait(run, () => awaitBoundedCookieRestoreOrThrow(run))
  routeRestoreNavWaits.set(filePath, entry)
  return entry.wait
}

// Revoke the tracker synchronously. A stalled snapshot read no longer owns the jar.
export async function forgetBrowserRoutePartitionSessionCookies(partition: string): Promise<void> {
  if (!isBrowserRoutePartition(partition)) {
    return
  }
  const filePath = routeSnapshotPath(partition)
  const existing = routeRestores.get(filePath)
  if (existing) {
    existing.cancelled = true
    routeRestores.delete(filePath)
  }
  retiredRouteSnapshots.add(filePath)
  dismissRouteCookieNotices(partition)
  settledRouteRestores.delete(filePath)
  routeRestoreNavWaits.delete(filePath)
  await retireSessionCookieSnapshot(filePath, removeSessionCookieSnapshot)
}

export function releaseRetiredRoutePartitions(partitions: readonly string[]): void {
  for (const partition of partitions) {
    if (isBrowserRoutePartition(partition)) {
      retiredRouteSnapshots.delete(routeSnapshotPath(partition))
    }
  }
}

/** For a browser profile being deleted. */
export function forgetBrowserSessionCookies(profileId: string): void {
  try {
    void retireSessionCookieSnapshot(snapshotPath(profileId), removeSessionCookieSnapshot).catch(
      (error: unknown) => warnForgetFailed(profileId, error)
    )
  } catch (error) {
    warnForgetFailed(profileId, error)
  }
}

function warnForgetFailed(label: string, error: unknown): void {
  console.warn('[browser-session-cookies] Could not delete saved cookies for', label, error)
}
