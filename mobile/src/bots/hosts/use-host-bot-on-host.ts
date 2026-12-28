import { useCallback, useRef, useSyncExternalStore } from 'react'
import type { PhoneBot } from '../core/host-bots-operations'
import { hostKeyOfBot, readHostBotById, subscribeHostBots } from '../core/host-bot-store'
import { subscribeToNothing } from '../../../../src/shared/collections/subscribe-to-nothing'

/** One bot on a single host, skipping status/othersWork ticks and keeping the cached snapshot while `same` holds. */
export function useHostBotOnHost(
  hostKey: string | null,
  botId: string,
  same: (a: PhoneBot, b: PhoneBot) => boolean = Object.is
): PhoneBot | null {
  const cached = useRef<PhoneBot | null>(null)
  const subscribeBot = useCallback(
    (onStoreChange: () => void) => {
      if (hostKey === null) {
        return subscribeToNothing()
      }
      return subscribeHostBots((changedKey) => {
        if (changedKey === undefined || changedKey === hostKey) {
          onStoreChange()
        }
      })
    },
    [hostKey]
  )
  const read = useCallback(() => {
    const next = hostKey === null ? null : readHostBotById(hostKey, botId)
    const prev = cached.current
    if (
      prev !== next &&
      (!prev ||
        !next ||
        prev.id !== next.id ||
        hostKeyOfBot(prev) !== hostKeyOfBot(next) ||
        !same(prev, next))
    ) {
      cached.current = next
    }
    return cached.current
  }, [hostKey, botId, same])
  return useSyncExternalStore(subscribeBot, read, () => null)
}
