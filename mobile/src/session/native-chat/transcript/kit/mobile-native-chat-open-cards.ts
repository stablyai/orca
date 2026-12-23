// Several cards can wait at once, but only the newest one's button is filled, so there is one thing to
// press on the screen. A card scrolled out of the window keeps its place.
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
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

/** The transcript row a card draws in: when it was written, which orders the cards, and whether it is
 *  still mounted. */
export type MobileNativeChatCardRow = { at: number; mounted: { current: boolean } }

export const MobileNativeChatCardRowContext = createContext<MobileNativeChatCardRow | null>(null)

export function useMobileNativeChatCardRow(at: number): MobileNativeChatCardRow {
  const mounted = useRef(true)
  useLayoutEffect(() => {
    mounted.current = true
    // Runs before the row's own children are taken down.
    return () => {
      mounted.current = false
    }
  }, [])
  return useMemo(() => ({ at, mounted }), [at])
}

const NEVER = (): (() => void) => () => {}

/** Whether this card's button is the filled one. True outside a chat, where a card is alone. */
export function useMobileNativeChatNewestCard(
  cards: MobileNativeChatOpenCards | undefined,
  key: string | undefined,
  waits: boolean
): boolean {
  const row = useContext(MobileNativeChatCardRowContext)
  const at = row?.at ?? 0
  useLayoutEffect(() => {
    if (!cards || key === undefined) {
      return
    }
    if (waits) {
      cards.open(key, at)
    } else {
      cards.close(key)
    }
    return () => {
      // Gone while its row stays: something else draws there now. A row out of the window keeps its place.
      if (row?.mounted.current !== false) {
        cards.close(key)
      }
    }
  }, [cards, key, at, row, waits])
  const read = useCallback(
    () => !cards || key === undefined || cards.newest() === key,
    [cards, key]
  )
  return useSyncExternalStore(cards?.subscribe ?? NEVER, read, read)
}
