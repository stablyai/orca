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
import { createKeyedUpdateListeners } from '../../../../host-screen/identity/updates/keyed-update-listeners'
import { subscribeToNothing } from '../../../../../../src/shared/collections/subscribe-to-nothing'

export const mobileNativeChatCardKey = (row: string, card: string): string => `card:${row}:${card}`

export type MobileNativeChatOpenCards = {
  open: (key: string, at: number) => void
  close: (key: string) => void
  retain: (row: string, drawn: ReadonlySet<string>) => void
  /** Drops the row's cards that aren't in `drawn`. */
  settle: (row: string, drawn: ReadonlySet<string>) => void
  newest: () => string | null
  subscribeKey: (key: string, listener: () => void) => () => void
}

export function createMobileNativeChatOpenCards(): MobileNativeChatOpenCards {
  const cards = new Map<string, number>()
  const away = new Map<string, readonly string[]>()
  const listeners = createKeyedUpdateListeners()
  let newest: string | null = null
  const publish = (next: string | null): void => {
    if (next !== newest) {
      const affected: string[] = []
      if (newest !== null) {
        affected.push(newest)
      }
      if (next !== null) {
        affected.push(next)
      }
      newest = next
      listeners.notify(affected)
    }
  }
  const chooseNewest = (): void => {
    let next: string | null = null
    let latest = -Infinity
    for (const [key, at] of cards) {
      if (at >= latest) {
        next = key
        latest = at
      }
    }
    publish(next)
  }
  return {
    open: (key, at) => {
      const previous = cards.get(key)
      if (previous === at) {
        return
      }
      cards.set(key, at)
      if (cards.size === 1) {
        publish(Number.isNaN(at) ? null : key)
        return
      }
      const latest = newest === null ? -Infinity : cards.get(newest)!
      if (at > latest || (previous === undefined && at === latest)) {
        publish(key)
      } else if (key === newest || at === latest) {
        // Retiming keeps the original insertion order, which breaks ties.
        chooseNewest()
      }
    },
    close: (key) => {
      if (cards.delete(key) && key === newest) {
        chooseNewest()
      }
    },
    retain: (row, drawn) => {
      if (drawn.size > 0) {
        away.set(row, [...drawn])
      }
    },
    settle: (row, drawn) => {
      const previous = away.get(row)
      if (!previous) {
        return
      }
      away.delete(row)
      for (const key of previous) {
        if (!drawn.has(key)) {
          cards.delete(key)
        }
      }
      if (newest !== null && !cards.has(newest)) {
        chooseNewest()
      }
    },
    newest: () => newest,
    subscribeKey: listeners.subscribeKey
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
      cards?.retain(rowKey, drawn)
    }
  }, [cards, rowKey, drawn])
  return useMemo(() => ({ at, mounted, drawn }), [at, drawn])
}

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
    () => !cards || key === undefined || (waits && cards.newest() === key),
    [cards, key, waits]
  )
  const subscribe = useCallback(
    (listener: () => void) =>
      waits && cards && key !== undefined
        ? cards.subscribeKey(key, listener)
        : subscribeToNothing(),
    [cards, key, waits]
  )
  return useSyncExternalStore(subscribe, read, read)
}
