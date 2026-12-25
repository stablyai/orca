// Several cards can wait at once, but only the newest one's button is filled, so there is one thing to
// press on the screen. A card scrolled out of the window keeps its place.
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'

export const mobileNativeChatCardKey = (row: string, card: string): string => `card:${row}:${card}`

export type MobileNativeChatOpenCards = {
  open: (key: string, at: number) => void
  close: (key: string) => void
  /** Drops the row's cards that aren't in `drawn`. */
  settle: (row: string, drawn: ReadonlySet<string>) => void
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
    settle: (row, drawn) => {
      for (const key of cards.keys()) {
        if (key.startsWith(mobileNativeChatCardKey(row, '')) && !drawn.has(key)) {
          cards.delete(key)
        }
      }
      changed()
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
export type MobileNativeChatCardRow = {
  at: number
  mounted: { current: boolean }
  /** The cards it has up. */
  drawn: Set<string>
}

export const MobileNativeChatCardRowContext = createContext<MobileNativeChatCardRow | null>(null)

export function useMobileNativeChatCardRow(
  cards: MobileNativeChatOpenCards | undefined,
  rowKey: string,
  at: number
): MobileNativeChatCardRow {
  const mounted = useRef(true)
  const [drawn] = useState(() => new Set<string>())
  useLayoutEffect(() => {
    mounted.current = true
    // Its cards are up by now. One that was settled while the row was away has nothing to close it.
    cards?.settle(rowKey, drawn)
    // Runs before the row's own children are taken down.
    return () => {
      mounted.current = false
    }
  }, [cards, rowKey, drawn])
  return useMemo(() => ({ at, mounted, drawn }), [at, drawn])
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
      row?.drawn.add(key)
      cards.open(key, at)
    } else {
      cards.close(key)
    }
    return () => {
      row?.drawn.delete(key)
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
