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
      const beforeFirstWrite =
        await browserSessionRegistry.preparePendingCookieCleanup(targetPartition)
      return openCookieClearStore(targetSession, { ...options, beforeFirstWrite })
    },
    flushStore: () => targetSession.cookies.flushStore()
  }
}
