type Bounds = { top: number; bottom: number }
export type MeasuredBotGroupRow = Bounds & { key: string }
type Position = Bounds & { scrollTop: number; maxScrollTop: number; scale: number }
type Anchor = { key: string; inset: number; epoch: number }

export function botGroupReadingRow(viewport: Bounds, rows: readonly MeasuredBotGroupRow[]) {
  return viewport.bottom > viewport.top
    ? rows.find(
        (row) => row.bottom > viewport.top && row.top < viewport.bottom && row.bottom > row.top
      )
    : undefined
}

export function createBotGroupLayoutAnchor() {
  let epoch = 0
  let pending: Anchor | undefined
  return {
    navigate() {
      epoch++
      pending = undefined
    },
    pending: () => pending,
    capture(viewport: Bounds, rows: readonly MeasuredBotGroupRow[]) {
      if (!pending) {
        const row = botGroupReadingRow(viewport, rows)
        if (row) {
          pending = { key: row.key, inset: row.top - viewport.top, epoch }
        }
      }
      return pending
    },
    restore(
      anchor: Anchor | undefined,
      viewport: Position,
      row: MeasuredBotGroupRow | undefined,
      write: (offset: number) => void
    ) {
      if (!anchor || anchor !== pending || anchor.epoch !== epoch) {
        return
      }
      pending = undefined
      if (!row || row.key !== anchor.key || row.bottom <= row.top || viewport.scale <= 0) {
        return
      }
      const delta = (row.top - viewport.top - anchor.inset) / viewport.scale
      const target = Math.min(viewport.maxScrollTop, Math.max(0, viewport.scrollTop + delta))
      if (Math.abs(target - viewport.scrollTop) > 0.5) {
        write(target)
      }
    }
  }
}

export function botGroupTimelinePrefix(
  keys: readonly string[],
  measured: ReadonlyMap<string, number | null>,
  gap: number,
  estimate: number
): number[] {
  const prefix = [0]
  for (const [index, key] of keys.entries()) {
    const height = measured.get(key)
    // A hidden wrapper contributes neither a box nor a gap; an unseen row is estimated.
    prefix.push(prefix[index]! + (height === null ? 0 : (height ?? estimate) + gap))
  }
  return prefix
}

function indexAt(prefix: readonly number[], offset: number): number {
  let low = 0
  let high = prefix.length - 1
  while (low < high) {
    const middle = (low + high) >>> 1
    if (prefix[middle + 1]! <= offset) {
      low = middle + 1
    } else {
      high = middle
    }
  }
  return low
}

export function botGroupTimelineRange({
  prefix,
  top,
  height,
  following,
  complete,
  pins
}: {
  prefix: readonly number[]
  top: number
  height: number
  following: boolean
  complete: boolean
  pins: readonly number[]
}) {
  const count = prefix.length - 1
  if (complete || count === 0) {
    return { start: 0, end: count }
  }
  const extent = prefix[count]!
  // Cold layout still reports scrollTop=0; choose the logical tail before the DOM exists.
  const startOffset = following ? Math.max(0, extent - height) : Math.max(0, top)
  let start = Math.max(0, Math.min(count - 1, indexAt(prefix, startOffset)) - 2)
  let end = following ? count : Math.min(count, indexAt(prefix, startOffset + height) + 3)
  for (const pin of pins) {
    if (pin >= 0 && pin < count) {
      start = Math.min(start, pin)
      end = Math.max(end, pin + 1)
    }
  }
  return { start, end }
}
