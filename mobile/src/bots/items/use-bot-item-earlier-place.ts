import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { HostInstance } from 'react-native'

/** Where a card starts within the Activity, whatever the scroll. The page only draws on the web. */
function topWithin(root: unknown, card: unknown): number | null {
  return root instanceof HTMLElement && card instanceof HTMLElement
    ? card.getBoundingClientRect().top - root.getBoundingClientRect().top
    : null
}

/** Reports how far earlier activity, once drawn, moved the first comment shown when the reader asked for it,
 *  and where in the window that comment was before. */
export function useBotItemEarlierPlace({
  cards,
  shownFrom,
  onEarlierShown
}: {
  cards: RefObject<ReadonlyMap<string, HostInstance>>
  /** Changes when earlier activity is drawn. */
  shownFrom: string
  onEarlierShown: ((added: number, wasAt: number) => void) | undefined
}) {
  const root = useRef<HostInstance>(null)
  const kept = useRef<{ id: string; top: number; from: string } | null>(null)
  const keepPlace = (shown: readonly { key: string }[]) => {
    const id = shown.find((entry) => cards.current.has(entry.key))?.key
    const top = id === undefined ? null : topWithin(root.current, cards.current.get(id))
    kept.current = id === undefined || top === null ? null : { id, top, from: shownFrom }
  }
  useLayoutEffect(() => {
    const place = kept.current
    if (!place) {
      return
    }
    const top = topWithin(root.current, cards.current.get(place.id))
    // Until the earlier entries are drawn, anything else that moves the comment only changes its place.
    if (place.from === shownFrom) {
      place.top = top ?? place.top
      return
    }
    // Dropped even when the comment folded meanwhile, so opening it later moves nothing.
    kept.current = null
    const activity: unknown = root.current
    if (top !== null && activity instanceof HTMLElement) {
      onEarlierShown?.(top - place.top, activity.getBoundingClientRect().top + place.top)
    }
  })
  return { root, keepPlace }
}
