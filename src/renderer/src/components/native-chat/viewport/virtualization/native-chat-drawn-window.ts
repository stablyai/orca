import type { VirtualItem, Virtualizer } from '@tanstack/react-virtual'
import { hasUnseenScrollWrite } from './use-native-chat-scroll-margin'

type WindowHandle = Virtualizer<HTMLDivElement, Element>
type DrawnWindow = {
  items: readonly VirtualItem[]
  gap: number
  margin: number
  reflowing: boolean
}

const drawnWindows = new WeakMap<WindowHandle, DrawnWindow>()

export function lastDrawnItems(virtualizer: WindowHandle): readonly VirtualItem[] {
  return drawnWindows.get(virtualizer)?.items ?? []
}

function reflowing(virtualizer: WindowHandle, drawn: DrawnWindow): boolean {
  return (
    drawn.gap !== virtualizer.options.gap ||
    (drawn.margin !== 0 && drawn.margin !== virtualizer.options.scrollMargin) ||
    (drawn.reflowing &&
      hasUnseenScrollWrite(virtualizer.scrollOffset ?? 0, virtualizer.scrollElement))
  )
}

// A font change can move the entire window before the scroll event catches up. Keep the focused row mounted.
export function rowsDuringReflow(
  virtualizer: WindowHandle,
  pinned: ReadonlySet<number>
): VirtualItem[] | undefined {
  const drawn = drawnWindows.get(virtualizer)
  if (!drawn?.items.length || !reflowing(virtualizer, drawn)) {
    return
  }
  // A deferred scroll adjustment shifts the rendered window away from the cached coordinates.
  const [first] = virtualizer.getVirtualItems()
  const measurements = virtualizer.measurementsCache
  if (first && first.start !== measurements[first.index]?.start) {
    return
  }
  const rows: VirtualItem[] = []
  for (const { index, key } of drawn.items) {
    const current = measurements[index]
    if (!current || current.key !== key) {
      return
    }
    rows.push(current)
  }
  for (const index of pinned) {
    if (measurements[index] && !rows.some((row) => row.index === index)) {
      rows.push(measurements[index])
    }
  }
  return rows.length === drawn.items.length ? rows : rows.sort((a, b) => a.index - b.index)
}

export function commitDrawnRows(virtualizer: WindowHandle, items: readonly VirtualItem[]): void {
  const drawn = drawnWindows.get(virtualizer)
  drawnWindows.set(virtualizer, {
    items,
    gap: virtualizer.options.gap,
    margin: virtualizer.options.scrollMargin,
    reflowing:
      !!drawn && !virtualizer.options.useCachedMeasurements && reflowing(virtualizer, drawn)
  })
}
