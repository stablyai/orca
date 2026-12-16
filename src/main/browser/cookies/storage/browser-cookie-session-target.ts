import { session } from 'electron'
import { openCookieClearStore } from '../browser-cookie-clear-store'
import type { CookieImportTarget } from '../imports/cookie-import-contracts'

export function cookieImportTarget(
  targetPartition: string,
  targetSession = session.fromPartition(targetPartition)
): CookieImportTarget {
  return {
    partition: targetPartition,
    mutationLockOwner: targetSession,
    openWriteStore: async (options) => {
      const { browserSessionRegistry } =
        await import('../../sessions/profiles/browser-session-registry')
      const consume = await browserSessionRegistry.preparePendingCookieCleanup(
        targetPartition,
        true
      )
      const cleanup = await browserSessionRegistry.preparePendingCookieCleanup(targetPartition)
      return openCookieClearStore(targetSession, {
        ...options,
        beforeFirstWrite: () => {
          consume()
          try {
            cleanup()
          } catch {
            // The durable consumed marker retries cleanup at startup.
          }
        }
      })
    },
    flushStore: () => targetSession.cookies.flushStore()
  }
}
