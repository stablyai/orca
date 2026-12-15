import { isBrowserRoutePartition } from '../../routing/partitions/browser-route-identity'
import { waitForBrowserRoutePartitionRetirement } from '../../routing/partitions/browser-route-partition-retirement-gate'
import {
  awaitBoundedCookieRestoreOrThrow,
  COOKIE_RESTORE_UNREAD_ERROR,
  type RetainedBoundedWait
} from '../../sessions/profiles/browser-session-lazy-init-state'
import {
  removeSessionCookieSnapshot,
  routeSnapshotPath,
  snapshotPath
} from './browser-session-cookie-snapshot-file'
import { retireSessionCookieSnapshot } from './browser-session-cookie-tracker'

const routeRestores = new Map<string, Promise<void>>()
const settledRouteRestores = new Set<string>()
const routeRestoreNavWaits = new Map<string, RetainedBoundedWait<Promise<void>>>()

/**
 * SSH and This-device pages open their route partition on demand, so its saved session cookies
 * go back before its first page loads. Failed restores are evicted so later retries recover.
 */
export async function restoreBrowserRoutePartitionSessionCookies(
  partition: string,
  options: { allowUnreadSnapshot?: boolean } = {}
): Promise<void> {
  await waitForBrowserRoutePartitionRetirement(partition)
  const filePath = routeSnapshotPath(partition)
  let restore = routeRestores.get(filePath)
  if (!restore) {
    settledRouteRestores.delete(filePath)
    routeRestoreNavWaits.delete(filePath)
    const run = (async () => {
      const [{ restoreSnapshotTargets }, saveNow] = await Promise.all([
        import('./browser-session-cookie-restore'),
        import('./browser-session-cookie-save-now')
      ])
      await restoreSnapshotTargets([{ label: 'route partition', filePath, partition }])
      const outcome = saveNow.readSessionCookieRestoreOutcome?.(partition) ?? 'complete'
      if (outcome === 'unread') {
        throw new Error(COOKIE_RESTORE_UNREAD_ERROR)
      }
      if (outcome === 'aborted') {
        throw new Error('browser_session_cookie_restore_aborted')
      }
    })()
    routeRestores.set(filePath, run)
    void run.then(
      () => {
        if (routeRestores.get(filePath) === run) {
          settledRouteRestores.add(filePath)
          if (routeRestoreNavWaits.get(filePath)?.work === run) {
            routeRestoreNavWaits.delete(filePath)
          }
        }
      },
      () => {
        if (routeRestores.get(filePath) === run) {
          routeRestores.delete(filePath)
          settledRouteRestores.delete(filePath)
          if (routeRestoreNavWaits.get(filePath)?.work === run) {
            routeRestoreNavWaits.delete(filePath)
          }
        }
      }
    )
    restore = run
  }
  if (!options.allowUnreadSnapshot) {
    return restore
  }
  return restore.catch((error: unknown) => {
    if (error instanceof Error && error.message === COOKIE_RESTORE_UNREAD_ERROR) {
      return
    }
    throw error
  })
}

export function isBrowserRoutePartitionCookiesReady(partition: string): boolean {
  return (
    isBrowserRoutePartition(partition) && settledRouteRestores.has(routeSnapshotPath(partition))
  )
}

/** Bounded retryable cookie-restore gate for route navigation and extension startup. */
export function whenBrowserRoutePartitionCookiesReady(
  partition: string,
  options: { retryWait?: boolean } = {}
): Promise<void> {
  const filePath = routeSnapshotPath(partition)
  if (settledRouteRestores.has(filePath)) {
    return Promise.resolve()
  }
  const run = restoreBrowserRoutePartitionSessionCookies(partition)
  const existing = routeRestoreNavWaits.get(filePath)
  if (existing && existing.work === run && (!options.retryWait || !existing.settled)) {
    return existing.wait
  }
  const entry: RetainedBoundedWait<Promise<void>> = {
    work: run,
    settled: false,
    wait: Promise.resolve()
  }
  entry.wait = awaitBoundedCookieRestoreOrThrow(run).finally(() => {
    entry.settled = true
  })
  void entry.wait.catch(() => {})
  routeRestoreNavWaits.set(filePath, entry)
  return entry.wait
}

/**
 * For route partition storage being cleared: its saved session cookies go with it, before the jar
 * is. Its restore stays settled until `releaseRetiredRoutePartitions` runs once retirement settles
 * (whether cleared, failed, or aborted), so no page restores/tracks the jar mid-retirement while
 * any reopened still-bound jar resumes tracking afterward.
 */
export async function forgetBrowserRoutePartitionSessionCookies(partition: string): Promise<void> {
  if (!isBrowserRoutePartition(partition)) {
    return
  }
  const filePath = routeSnapshotPath(partition)
  // One already reading the file (or past its page's timeout) finishes before the file goes.
  const restore = routeRestores.get(filePath)
  const settledRestore = restore ? restore.catch(() => {}) : Promise.resolve()
  routeRestores.set(filePath, settledRestore)
  settledRouteRestores.delete(filePath)
  routeRestoreNavWaits.delete(filePath)
  await settledRestore
  // File first: any restore that starts from here on reads nothing.
  await retireSessionCookieSnapshot(filePath, removeSessionCookieSnapshot)
}

/** After a route partition's retirement settles: its next page restores and tracks it again. */
export function releaseRetiredRoutePartitions(partitions: readonly string[]): void {
  for (const partition of partitions) {
    if (isBrowserRoutePartition(partition)) {
      const filePath = routeSnapshotPath(partition)
      routeRestores.delete(filePath)
      settledRouteRestores.delete(filePath)
      routeRestoreNavWaits.delete(filePath)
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
