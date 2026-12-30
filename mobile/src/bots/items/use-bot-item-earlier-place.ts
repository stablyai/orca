import { useLayoutEffect, useRef } from 'react'
import type { HostInstance } from 'react-native'
import type { BotItemActivityEntry } from '../../../../src/shared/bots/items/bot-item-activity'

type Shown = readonly Pick<BotItemActivityEntry, 'kind'>[]
type PlacedRow = { element: Element; worker: boolean; top: number }

/** An Activity row that earlier activity may have moved: where it was and is within the Activity. */
export type BotItemMovedRow = { worker: boolean; from: number; to: number }

/** Where each entry's row is within the Activity, whatever the scroll. The page only draws on the web. */
function placeRows(activity: unknown, shown: Shown, rowsAbove: number): PlacedRow[] {
  if (!(activity instanceof HTMLElement)) {
    return []
  }
  const start = activity.getBoundingClientRect().top
  return shown.flatMap((entry, index) => {
    const element = activity.children[index + rowsAbove]
    if (!element) {
      return []
    }
    const top = element.getBoundingClientRect().top - start
    return [{ element, worker: entry.kind === 'worker', top }]
  })
}

/** Reports where the rows shown went once the earlier activity the reader asked for is drawn. */
export function useBotItemEarlierPlace({
  shown,
  rowsAbove,
  shownFrom,
  onEarlierShown
}: {
  shown: Shown
  /** Rows the Activity draws above its first entry: the button or the Retry row. */
  rowsAbove: number
  /** Changes when earlier activity is drawn. */
  shownFrom: string
  onEarlierShown: ((activity: HTMLElement, rows: readonly BotItemMovedRow[]) => void) | undefined
}) {
  const root = useRef<HostInstance>(null)
  const kept = useRef<{ rows: PlacedRow[]; from: string } | null>(null)
  const keepPlace = () => {
    kept.current = { rows: placeRows(root.current, shown, rowsAbove), from: shownFrom }
  }
  useLayoutEffect(() => {
    const place = kept.current
    if (!place) {
      return
    }
    // Until the earlier entries are drawn, anything else that moves the rows only changes their place.
    if (place.from === shownFrom) {
      place.rows = placeRows(root.current, shown, rowsAbove)
      return
    }
    kept.current = null
    const activity: unknown = root.current
    if (!(activity instanceof HTMLElement)) {
      return
    }
    const start = activity.getBoundingClientRect().top
    onEarlierShown?.(
      activity,
      place.rows.flatMap(({ element, worker, top }) =>
        element.isConnected
          ? [{ worker, from: top, to: element.getBoundingClientRect().top - start }]
          : []
      )
    )
  })
  return { root, keepPlace }
}
