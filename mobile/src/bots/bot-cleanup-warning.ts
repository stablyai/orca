import { useSyncExternalStore } from 'react'
import * as z from 'zod'

export const botDeleteReply = z.looseObject({
  deleted: z.literal(true),
  googleSetupCleanupUnconfirmed: z.boolean().optional()
})

/** What a computer's list still has to say, by computer: its screen takes it once it is in view. */
function createHostNotice<T>() {
  const pending = new Map<string, T>()
  const listeners = new Set<() => void>()
  const changed = () => listeners.forEach((notify) => notify())
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  return {
    remember: (hostId: string, notice: T): void => {
      pending.set(hostId, notice)
      changed()
    },
    usePending: (hostId: string | undefined): T | undefined =>
      useSyncExternalStore(subscribe, () => (hostId ? pending.get(hostId) : undefined)),
    take: (hostId: string): boolean => {
      const found = pending.delete(hostId)
      if (found) {
        changed()
      }
      return found
    }
  }
}

// A deletion can outlive the session or WebView that sent it. Only an actual reply sets a warning.
export const botCleanupWarning = createHostNotice<true>()

/** That a deleted bot's chats may still be in an agent, in words. */
export const botCopiesLeft = createHostNotice<string>()
