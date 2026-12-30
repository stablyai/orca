import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { HostInstance } from 'react-native'
import type { BotItemActivityEntry } from '../../../../src/shared/bots/items/bot-item-activity'

/** Where a row starts within the Activity, whatever the scroll. The page only draws on the web. */
function topWithin(root: unknown, row: unknown): number | null {
  return root instanceof HTMLElement && row instanceof HTMLElement
    ? row.getBoundingClientRect().top - root.getBoundingClientRect().top
    : null
}

/** Reports how far earlier activity, once drawn, moved the first comment shown when the reader asked for it,
 *  and where in the window the first row it moved was before. */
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
  // `lead`: how far above the comment the first row that moves with it starts.
  const kept = useRef<{ id: string; top: number; lead: number; from: string } | null>(null)
  const keepPlace = (shown: readonly Pick<BotItemActivityEntry, 'key' | 'kind'>[]) => {
    const id = shown.find((entry) => cards.current.has(entry.key))?.key
    const top = id === undefined ? null : topWithin(root.current, cards.current.get(id))
    if (id === undefined || top === null) {
      kept.current = null
      return
    }
    // A worker line can stay above the older page. The button or Retry row is the first child.
    const moved = shown.findIndex((entry) => entry.kind !== 'worker')
    const activity: unknown = root.current
    const row = activity instanceof HTMLElement ? activity.children[moved + 1] : null
    kept.current = { id, top, lead: top - (topWithin(activity, row) ?? top), from: shownFrom }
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
      onEarlierShown?.(
        top - place.top,
        activity.getBoundingClientRect().top + place.top - place.lead
      )
    }
  })
  return { root, keepPlace }
}
