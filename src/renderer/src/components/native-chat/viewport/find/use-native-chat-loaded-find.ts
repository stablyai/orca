import { useLayoutEffect, useRef, useState } from 'react'
import { NATIVE_CHAT_FIND_FOLD_ATTRIBUTE } from './native-chat-find-query'
import type { FindLoadedRows, NativeChatLoadedFindRow } from './native-chat-loaded-find-rows'
import type { NativeChatFindMatches } from './use-native-chat-find-matches'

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

type Results = { query: string; total: number; choices: Choice[] }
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
  return { query, total, choices }
}

/** Use DOM ranges for mounted rows, projected matches for rows outside the window. */
export function useNativeChatLoadedFind({
  rootRef,
  query,
  isVisible,
  restoredQuery,
  findLoadedRows,
  revealRow
}: {
  rootRef: React.RefObject<HTMLDivElement | null>
  query: string
  isVisible: boolean
  restoredQuery: string | null | undefined
  findLoadedRows: FindLoadedRows | undefined
  revealRow: (messageId: string) => void
}) {
  const searched = useRef(restoredQuery)
  const pending = useRef<PendingHit | null>(null)
  const order = useRef<WindowOrder | null>(null)
  const [results, setResults] = useState<Results | null>(null)
  const [pendingPlace, setPendingPlace] = useState<{ query: string; index: number } | null>(null)
  useLayoutEffect(() => {
    return () => {
      pending.current = null
    }
  }, [isVisible, query])

  function reveal(messageId: string, occurrence: number, index: number): void {
    pending.current = { query, messageId, occurrence, unfolding: false }
    setPendingPlace({ query, index })
    revealRow(messageId)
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
    const loaded = query ? findLoadedRows?.(query) : undefined
    if (!loaded) {
      searched.current = query
      clearLanding()
      order.current = null
      setResults(null)
      return
    }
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
      !sameOrder(previous.mounted, mountedIndexes) ||
      !sameOrder(previous.matches, matchIndexes)
    ) {
      const next = orderMatches(query, loaded, mounted, matchIndexes)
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
      }
    } else {
      clearLanding()
      const first = order.current?.results.choices[0]
      if (searched.current !== query && matches.length === 0 && first && 'messageId' in first) {
        reveal(first.messageId, 0, first.place)
      }
    }
    searched.current = query
  }

  function navigation(drawn: NativeChatFindMatches) {
    if (!results || results.query !== query) {
      return null
    }
    const { choices, total } = results
    const drawnChoice = choices.find(
      (choice) => 'drawnIndex' in choice && choice.drawnIndex === drawn.activeIndex
    )
    const activeIndex =
      pendingPlace?.query === query ? pendingPlace.index : (drawnChoice?.place ?? -1)
    return {
      matchCount: total,
      activeIndex,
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
