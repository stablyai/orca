/**
 * Copies one browser partition's cookies into another, without overwriting what the target holds
 * and without touching the source. Reads and writes go through CDP: Electron's cookies API drops
 * the partition key, which would turn a partitioned cookie into a cross-site one.
 */
import { session, type Session } from 'electron'
import { retainCookieCopyPartition } from '../routing/partitions/browser-route-partition-retention'
import {
  emptyWslMoveBrowserCookieCopyCounts,
  type WslMoveBrowserCookieCopyCounts
} from '../../../shared/wsl-move/wsl-move-browser-cookie-copy'
import { planBrowserPartitionCookieCopy } from './browser-partition-cookie-copy-plan'
import { openCookieClearStore } from './browser-cookie-clear-store'
import type { CdpCookie } from './browser-cdp-cookie'
import { isFatalCookieStoreError } from './browser-cookie-debugger-session'
import { captureCookieCopyOwner, type CookieCopyGenerations } from './browser-cookie-copy-owner'
import { withCookieMutationLock } from './mutation/cookie-mutation-lock'
import { isBrowserRoutePartition } from '../routing/partitions/browser-route-identity'
import { browserSessionRegistry } from '../sessions/profiles/browser-session-registry'
import {
  getBrowserCookieShutdownSignal,
  isBrowserCookieShuttingDown
} from './session-restore/browser-cookie-shutdown-signal'

export {
  planBrowserPartitionCookieCopy,
  type BrowserPartitionCookieCopyPlan
} from './browser-partition-cookie-copy-plan'

async function ensurePartitionCookiesRestored(partition: string): Promise<void> {
  if (isBrowserRoutePartition(partition)) {
    const { restoreBrowserRoutePartitionSessionCookies } =
      await import('./session-restore/browser-session-cookie-route-restore')
    await restoreBrowserRoutePartitionSessionCookies(partition)
    return
  }
  await browserSessionRegistry.ensureSessionInitialized(partition, {
    readiness: 'cookies'
  })
}

/**
 * Merges `sourcePartition`'s cookies into `destinationPartition`. Re-running it after a crash
 * writes nothing twice: every cookie the first run wrote is already present.
 */
export async function copyBrowserPartitionCookies(
  sourcePartition: string,
  destinationPartition: string,
  isHostCurrent: () => boolean,
  generations: CookieCopyGenerations,
  excludeGoogle = false
): Promise<WslMoveBrowserCookieCopyCounts> {
  if (sourcePartition === destinationPartition) {
    throw new Error('browser_partition_cookie_copy_same_partition')
  }
  const shutdownSignal = getBrowserCookieShutdownSignal()
  if (isBrowserCookieShuttingDown() || shutdownSignal.aborted) {
    throw new Error('browser_session_cookies_quitting')
  }
  if (!isHostCurrent()) {
    throw new Error('browser_partition_cookie_copy_canceled')
  }
  const from = captureCookieCopyOwner(sourcePartition, generations.source)
  const to = captureCookieCopyOwner(destinationPartition, generations.destination)
  const isCopyAuthorized = (): boolean => isHostCurrent() && from.isCurrent() && to.isCurrent()
  const assertCopyAuthorized = (): void => {
    if (isBrowserCookieShuttingDown() || shutdownSignal.aborted) {
      throw new Error('browser_session_cookies_quitting')
    }
    if (!isCopyAuthorized()) {
      throw new Error('browser_partition_cookie_copy_canceled')
    }
  }
  const release = retainCookieCopyPartition(destinationPartition)
  try {
    assertCopyAuthorized()
    await Promise.all([
      ensurePartitionCookiesRestored(sourcePartition),
      ensurePartitionCookiesRestored(destinationPartition)
    ])
    assertCopyAuthorized()
    const { assertSessionCookieRestoreCompleteOrThrow, saveSessionCookiesDurablyOrThrow } =
      await import('./session-restore/browser-session-cookie-save-now')
    await Promise.all([
      assertSessionCookieRestoreCompleteOrThrow(sourcePartition, { requireAllRestored: true }),
      assertSessionCookieRestoreCompleteOrThrow(destinationPartition, { requireAllRestored: true })
    ])
    assertCopyAuthorized()
    const sourceCookies = await withCookieMutationLock(from.owner, async () => {
      assertCopyAuthorized()
      const source = openCookieClearStore(from.owner, { signal: shutdownSignal })
      const onAbort = (): void => source.dispose()
      shutdownSignal.addEventListener('abort', onAbort, { once: true })
      try {
        const rows = await source.readAllCdpCookies()
        assertCopyAuthorized()
        return rows
      } finally {
        shutdownSignal.removeEventListener('abort', onAbort)
        source.dispose()
      }
    })
    assertCopyAuthorized()
    const counts = await mergeCdpCookiesIntoSession(sourceCookies, to.owner, {
      signal: shutdownSignal,
      throwOnAbort: true,
      isAuthorized: isCopyAuthorized,
      excludeGoogle
    })
    assertCopyAuthorized()
    const sourceHasSessionCookies = sourceCookies.some((cookie) => cookie.session === true)
    if (counts.copiedSessionOnly > 0 || (counts.skippedPresent > 0 && sourceHasSessionCookies)) {
      await saveSessionCookiesDurablyOrThrow(destinationPartition)
    }
    assertCopyAuthorized()
    return counts
  } finally {
    release()
  }
}

/** Writes the cookies `destinationSession` does not already hold, keeping each one's partition key. */
export async function mergeCdpCookiesIntoSession(
  cookies: readonly CdpCookie[],
  destinationSession: Session,
  options: {
    sameJar?: boolean
    excludeGoogle?: boolean
    signal?: AbortSignal
    throwOnAbort?: boolean
    isAuthorized?: () => boolean
  } = {}
): Promise<WslMoveBrowserCookieCopyCounts> {
  const aborted = (): boolean =>
    Boolean(
      options.signal?.aborted ||
      isBrowserCookieShuttingDown() ||
      (options.isAuthorized && !options.isAuthorized())
    )
  const abortError = (): Error =>
    options.signal?.aborted || isBrowserCookieShuttingDown()
      ? new Error('browser_session_cookies_quitting')
      : new Error('browser_partition_cookie_copy_canceled')
  if (aborted()) {
    if (options.throwOnAbort) {
      throw abortError()
    }
    return emptyWslMoveBrowserCookieCopyCounts()
  }
  const destination = openCookieClearStore(destinationSession, {
    signal: options.signal,
    canWrite: () => !aborted()
  })
  const onAbort = (): void => destination.dispose()
  options.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    return await withCookieMutationLock(destinationSession, async () => {
      if (aborted()) {
        if (options.throwOnAbort) {
          throw abortError()
        }
        return emptyWslMoveBrowserCookieCopyCounts()
      }
      const plan = planBrowserPartitionCookieCopy(
        cookies,
        await destination.readAllCdpCookies(),
        options
      )
      for (const identity of plan.writes) {
        if (aborted()) {
          if (options.throwOnAbort) {
            throw abortError()
          }
          break
        }
        try {
          await destination.writeCookieIdentity(identity)
        } catch (error) {
          if (aborted()) {
            if (options.throwOnAbort) {
              throw abortError()
            }
            break
          }
          if (isFatalCookieStoreError(error)) {
            throw error
          }
          plan.counts.rejected += 1
          continue
        }
        plan.counts.copied += 1
        plan.counts.copiedHttpOnly += identity.httpOnly === true ? 1 : 0
        plan.counts.copiedPartitioned += identity.partitionKey ? 1 : 0
        plan.counts.copiedSessionOnly += identity.expirationDate === undefined ? 1 : 0
      }
      if (aborted() && options.throwOnAbort) {
        throw abortError()
      }
      return plan.counts
    })
  } finally {
    options.signal?.removeEventListener('abort', onAbort)
    destination.dispose()
  }
}

/** Resolves once the partition's cookie writes are on disk, not just in memory. */
export function flushBrowserPartitionCookies(partition: string): Promise<void> {
  return session.fromPartition(partition).cookies.flushStore()
}
