export type WorkerDockScrollAnchor = {
  id: string
  offset: number
  index: number
  order: readonly { id: string }[]
}

export function workerDockAnchorIndex(
  anchor: WorkerDockScrollAnchor,
  rows: readonly { id: string }[]
): number {
  const positions = new Map(rows.map((row, index) => [row.id, index]))
  const current = positions.get(anchor.id)
  if (current !== undefined) {
    return current
  }
  for (let index = anchor.index + 1; index < anchor.order.length; index++) {
    const next = positions.get(anchor.order[index].id)
    if (next !== undefined) {
      return next
    }
  }
  for (let index = anchor.index - 1; index >= 0; index--) {
    const previous = positions.get(anchor.order[index].id)
    if (previous !== undefined) {
      return previous
    }
  }
  return Math.min(anchor.index, rows.length - 1)
}

type RowSpan = { index: number; start: number; end: number }

/** Where the open card's list rests: its first visible row and how far into that row it is. A
 *  windowed list reads that row from its virtualizer's positions of every row: the window drawn last
 *  render may not reach a far scroll yet. */
export function workerDockScrollAnchorAt(
  element: HTMLElement,
  windowed: { getVirtualItemForOffset: (offset: number) => RowSpan | undefined } | null,
  rows: readonly { id: string }[]
): WorkerDockScrollAnchor | null {
  const first = windowed
    ? windowed.getVirtualItemForOffset(element.scrollTop)
    : [...element.querySelectorAll<HTMLElement>('[data-index]')]
        .map((node) => ({
          index: Number(node.dataset.index),
          start: node.offsetTop,
          end: node.offsetTop + node.offsetHeight
        }))
        .find((item) => item.end > element.scrollTop)
  return first && rows[first.index]
    ? {
        id: rows[first.index].id,
        offset: element.scrollTop - first.start,
        index: first.index,
        order: rows
      }
    : null
}

/** The row Up, Down, Home or End moves focus to; past the last row is `length` (the pill below). */
export function workerDockRowKeyTarget(key: string, index: number, length: number): number | null {
  switch (key) {
    case 'ArrowDown':
      return index + 1
    case 'ArrowUp':
      return Math.max(0, index - 1)
    case 'Home':
      return 0
    case 'End':
      return length - 1
    default:
      return null
  }
}

/** The next control Up or Down reaches inside a row that opens a tree, before leaving the row. */
function workerDockTreeKeyTarget(event: {
  key: string
  target: EventTarget | null
}): HTMLElement | null {
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
  const row =
    step && event.target instanceof Element
      ? event.target.closest<HTMLElement>('[data-worker-dock-row]')
      : null
  if (!row?.querySelector('[data-worker-dock-workflow]')) {
    return null
  }
  const stops = [
    ...row.querySelectorAll<HTMLElement>(
      '[data-worker-dock-open], [data-worker-dock-workflow] button:not(:disabled)'
    )
    // A collapsing tree stays mounted, but nothing in it can take focus.
  ].filter((stop) => !stop.closest('[inert]'))
  const at = event.target instanceof HTMLElement ? stops.indexOf(event.target) : -1
  return at === -1 ? null : (stops[at + step] ?? null)
}

/** Where a key pressed on a list row moves focus: another row's index, the chip above the first
 *  row, or null when the key is not a list move. */
function workerDockListKeyTarget(
  event: { key: string; target: EventTarget | null },
  ids: readonly string[]
): number | 'chip' | null {
  const row =
    event.target instanceof Element
      ? event.target.closest<HTMLElement>('[data-worker-dock-row]')
      : null
  const index = ids.indexOf(row?.dataset.workerDockRow ?? '')
  const next = index === -1 ? null : workerDockRowKeyTarget(event.key, index, ids.length)
  if (next === null) {
    return null
  }
  // The open chip heads the list: up from the first row returns to it.
  return event.key === 'ArrowUp' && index === 0 ? 'chip' : Math.min(next, ids.length - 1)
}

/** Moves focus for a list key pressed in the card, through an open tree's own controls first. */
export function moveWorkerDockListFocus(
  event: { key: string; target: EventTarget | null; preventDefault: () => void },
  ids: readonly string[],
  focusRow: (index: number) => void,
  chip: HTMLElement | null
): void {
  const inside = workerDockTreeKeyTarget(event)
  const next = inside ? null : workerDockListKeyTarget(event, ids)
  if (!inside && next === null) {
    return
  }
  event.preventDefault()
  const row =
    event.target instanceof Element ? event.target.closest('[data-worker-dock-row]') : null
  if (typeof next === 'number') {
    // Down from the last row's own tree stays there; its row is above.
    if (event.key !== 'ArrowDown' || row?.getAttribute('data-worker-dock-row') !== ids[next]) {
      focusRow(next)
    }
  } else {
    const to = inside ?? chip
    to?.focus()
  }
}

/** A soft edge where the card's list has more rows out of view: at the bottom while rows remain
 *  below, at the top once it has scrolled. Undefined when everything fits. */
export function workerDockScrollFade(element: HTMLElement): string | undefined {
  const top = element.scrollTop > 1
  const bottom = element.scrollTop + element.clientHeight < element.scrollHeight - 1
  if (!top && !bottom) {
    return undefined
  }
  const start = top ? 'transparent, black 16px' : 'black'
  const end = bottom ? 'black calc(100% - 16px), transparent' : 'black'
  return `linear-gradient(to bottom, ${start}, ${end})`
}
