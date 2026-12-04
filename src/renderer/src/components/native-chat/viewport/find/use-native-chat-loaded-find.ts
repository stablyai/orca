import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import {
  NATIVE_CHAT_FIND_FOLD_ATTRIBUTE,
  NATIVE_CHAT_FIND_READER_SCROLL
} from './native-chat-find-query'
import type {
  NativeChatLoadedFindIndex,
  NativeChatLoadedFindRow
} from './native-chat-loaded-find-rows'
import type { NativeChatFindMatches } from './use-native-chat-find-matches'
import type { NativeChatFind } from './use-native-chat-find'

const WINDOW_ROW = '[data-native-chat-window] > [data-index]'

type Choice = {
  index: number
  count: number
  place: number
} & ({ drawnIndex: number } | { messageId: string })

function rowOf(range: Range): HTMLElement | null {
  const start = range.startContainer
  return (start instanceof Element ? start : start.parentElement)?.closest(WINDOW_ROW) ?? null
}

type Results = { query: string; total: number; choices: Choice[]; incomplete: boolean }
type PendingHit = { query: string; messageId: string; occurrence: number; unfolding: boolean }
type WindowOrder = {
  loaded: readonly NativeChatLoadedFindRow[]
  mounted: readonly number[]
  matches: readonly number[]
  results: Results
}

function sameOrder(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((index, at) => index === b[at])
}

function orderMatches(
  query: string,
  incomplete: boolean,
  loaded: readonly NativeChatLoadedFindRow[],
  mounted: ReadonlyMap<number, HTMLElement>,
  matches: readonly number[]
): Results {
  const choices: Choice[] = []
  for (const hit of loaded) {
    if (!mounted.has(hit.index)) {
      choices.push({ ...hit, place: 0 })
    }
  }
  for (const [drawnIndex, index] of matches.entries()) {
    choices.push({ index, count: 1, place: 0, drawnIndex })
  }
  choices.sort((a, b) => a.index - b.index)
  let total = 0
  for (const choice of choices) {
    choice.place = total
    total += choice.count
  }
  return { query, total, choices, incomplete }
}

function nearestLoadedHit(
  choices: readonly Choice[],
  mounted: ReadonlyMap<number, HTMLElement>,
  scroller: Element | null
): Extract<Choice, { messageId: string }> | undefined {
  const viewport = scroller?.getBoundingClientRect()
  const visible: number[] = []
  for (const [index, row] of mounted) {
    const bounds = row.getBoundingClientRect()
    if (viewport && bounds.bottom > viewport.top && bounds.top < viewport.bottom) {
      visible.push(index)
    }
  }
  const start = visible[0] ?? 0
  const end = visible.at(-1) ?? start
  let nearest: Extract<Choice, { messageId: string }> | undefined
  let distance = Infinity
  for (const choice of choices) {
    if ('messageId' in choice) {
      const by = Math.max(start - choice.index, choice.index - end, 0)
      if (by < distance) {
        distance = by
        nearest = choice
      }
    }
  }
  return nearest
}

/** Use DOM ranges for mounted rows, projected matches for rows outside the window. */
export function useNativeChatLoadedFind({
  rootRef,
  query,
  isVisible,
  restoredQuery,
  getLoadedFindIndex,
  revealRow
}: {
  rootRef: React.RefObject<HTMLDivElement | null>
  query: string
  isVisible: boolean
  restoredQuery: string | null | undefined
} & Pick<NativeChatFind, 'getLoadedFindIndex' | 'revealRow'>) {
  const searched = useRef(restoredQuery)
  const pending = useRef<PendingHit | null>(null)
  const order = useRef<WindowOrder | null>(null)
  const [results, setResults] = useState<Results | null>(null)
  const [pendingPlace, setPendingPlace] = useState<{ query: string; index: number } | null>(null)
  const [index, setIndex] = useState<NativeChatLoadedFindIndex>()
  const lastSearch = useRef<{ query: string; args: Parameters<typeof update> } | null>(null)
  const refresh = useEffectEvent(() => {
    if (lastSearch.current?.query === query) {
      update(...lastSearch.current.args)
    }
  })
  useEffect(() => {
    if (!index || !isVisible) {
      return
    }
    const unsubscribe = index.subscribe(() => refresh())
    refresh()
    return unsubscribe
  }, [index, isVisible])
  useLayoutEffect(() => {
    const root = rootRef.current
    const onReaderScroll = (): void => {
      pending.current = null
      setPendingPlace(null)
      searched.current = query
    }
    root?.addEventListener(NATIVE_CHAT_FIND_READER_SCROLL, onReaderScroll)
    return () => {
      pending.current = null
      root?.removeEventListener(NATIVE_CHAT_FIND_READER_SCROLL, onReaderScroll)
    }
  }, [isVisible, query, rootRef])

  function reveal(messageId: string, occurrence: number, index: number): void {
    const landing = { query, messageId, occurrence, unfolding: false }
    pending.current = landing
    setPendingPlace({ query, index })
    revealRow(messageId, () => {
      if (pending.current === landing) {
        clearLanding()
      }
    })
  }

  function clearLanding(): void {
    pending.current = null
    setPendingPlace(null)
  }

  function update(
    matches: readonly Range[],
    allMatches: readonly Range[],
    drawn: NativeChatFindMatches
  ): void {
    lastSearch.current = { query, args: [matches, allMatches, drawn] }
    const source = getLoadedFindIndex?.()
    setIndex(source)
    source?.setQuery(query)
    if (!source || !query) {
      searched.current = query
      clearLanding()
      order.current = null
      setResults(null)
      return
    }
    const { rows: loaded, incomplete } = source.getSnapshot()
    const mounted = new Map<number, HTMLElement>()
    const column = rootRef.current?.querySelector('[data-native-chat-transcript-column]')
    for (const row of column?.querySelectorAll<HTMLElement>(WINDOW_ROW) ?? []) {
      mounted.set(Number(row.dataset.index), row)
    }
    const mountedIndexes = [...mounted.keys()]
    const matchIndexes = matches.map((match) => Number(rowOf(match)?.dataset.index ?? Infinity))
    const previous = order.current
    if (
      previous?.results.query !== query ||
      previous.loaded !== loaded ||
      previous.results.incomplete !== incomplete ||
      !sameOrder(previous.mounted, mountedIndexes) ||
      !sameOrder(previous.matches, matchIndexes)
    ) {
      const next = orderMatches(query, incomplete, loaded, mounted, matchIndexes)
      order.current = { loaded, mounted: mountedIndexes, matches: matchIndexes, results: next }
      setResults(next)
    }

    const landing = pending.current
    if (landing?.query === query) {
      const row = Array.from(mounted.values()).find(
        (node) => node.dataset.nativeChatMessageId === landing.messageId
      )
      if (row) {
        const found = allMatches.filter((match) => rowOf(match) === row)
        const match = found[landing.occurrence] ?? found[0]
        const index = match ? matches.indexOf(match) : -1
        if (index !== -1) {
          clearLanding()
          drawn.select(index)
        } else {
          const fold = match?.startContainer.parentElement?.closest(
            `[${NATIVE_CHAT_FIND_FOLD_ATTRIBUTE}]`
          )
          if (fold && !landing.unfolding) {
            landing.unfolding = true
            fold.dispatchEvent(new Event('beforematch'))
          } else if (!fold) {
            clearLanding()
          }
        }
      } else if (!incomplete && !loaded.some((hit) => hit.messageId === landing.messageId)) {
        clearLanding()
      }
    } else {
      clearLanding()
      if (searched.current !== query && matches.length === 0 && !incomplete) {
        const nearest = nearestLoadedHit(
          order.current?.results.choices ?? [],
          mounted,
          column?.closest('[data-native-chat-scroll]') ?? null
        )
        if (nearest) {
          reveal(nearest.messageId, 0, nearest.place)
        }
      }
    }
    if (!incomplete || matches.length) {
      searched.current = query
    }
  }

  function navigation(drawn: NativeChatFindMatches) {
    if (!results || results.query !== query) {
      return index && query
        ? { matchCount: 0, activeIndex: -1, incomplete: true, step: () => {} }
        : null
    }
    const { choices, total, incomplete } = results
    const drawnChoice = choices.find(
      (choice) => 'drawnIndex' in choice && choice.drawnIndex === drawn.activeIndex
    )
    const activeIndex =
      pendingPlace?.query === query ? pendingPlace.index : (drawnChoice?.place ?? -1)
    return {
      matchCount: total,
      activeIndex,
      incomplete,
      step(direction: 1 | -1) {
        if (!total) {
          return
        }
        const at =
          activeIndex < 0
            ? direction > 0
              ? 0
              : total - 1
            : (activeIndex + direction + total) % total
        const choice = choices.find(({ place, count }) => at >= place && at < place + count)
        if (!choice) {
          return
        }
        searched.current = query
        if ('drawnIndex' in choice) {
          clearLanding()
          drawn.select(choice.drawnIndex)
        } else {
          reveal(choice.messageId, at - choice.place, at)
        }
      }
    }
  }

  return { update, navigation }
}
