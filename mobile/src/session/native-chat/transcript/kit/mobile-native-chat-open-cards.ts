// Several cards can wait at once, but only the newest one's button is filled, so there is one thing to
// press on the screen. A card scrolled out of the window keeps its place.
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useSyncExternalStore
} from 'react'

export type MobileNativeChatOpenCards = {
  open: (key: string, at: number) => void
  close: (key: string) => void
  newest: () => string | null
  subscribe: (listener: () => void) => () => void
}

export function createMobileNativeChatOpenCards(): MobileNativeChatOpenCards {
  const cards = new Map<string, number>()
  const listeners = new Set<() => void>()
  let newest: string | null = null
  const changed = (): void => {
    let next: string | null = null
    let latest = -Infinity
    for (const [key, at] of cards) {
      if (at >= latest) {
        next = key
        latest = at
      }
    }
    if (next !== newest) {
      newest = next
      listeners.forEach((listener) => listener())
    }
  }
  return {
    open: (key, at) => {
      if (cards.get(key) !== at) {
        cards.set(key, at)
        changed()
      }
    },
    close: (key) => {
      if (cards.delete(key)) {
        changed()
      }
    },
    newest: () => newest,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }
}

/** When the row a card draws in was written, which orders the cards. */
export const MobileNativeChatRowAtContext = createContext(0)

const NEVER = (): (() => void) => () => {}

/** Whether this card's button is the filled one. True outside a chat, where a card is alone. */
export function useMobileNativeChatNewestCard(
  cards: MobileNativeChatOpenCards | undefined,
  key: string | undefined,
  waits: boolean
): boolean {
  const at = useContext(MobileNativeChatRowAtContext)
  useLayoutEffect(() => {
    if (!cards || key === undefined) {
      return
    }
    if (waits) {
      cards.open(key, at)
    } else {
      cards.close(key)
    }
  }, [cards, key, at, waits])
  const read = useCallback(
    () => !cards || key === undefined || cards.newest() === key,
    [cards, key]
  )
  return useSyncExternalStore(cards?.subscribe ?? NEVER, read, read)
}
