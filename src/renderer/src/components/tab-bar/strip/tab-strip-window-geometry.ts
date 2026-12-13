import { TAB_STRIP_GAP_PX, TAB_STRIP_INSET_PX } from './tab-strip-pill-metrics'
import { TAB_PILL_MIN_WIDTH_PX } from './tab-width-rules'

/** Overflowing tabs sit at their minimum width (tab-width-rules.ts), so unmounted runs need no measuring. */
export const TAB_STRIP_WINDOW_SLOT_PX = TAB_PILL_MIN_WIDTH_PX
export const TAB_STRIP_WINDOW_STRIDE_PX = TAB_STRIP_WINDOW_SLOT_PX + TAB_STRIP_GAP_PX
/** Below this every tab renders; at this count the minimum widths alone overflow any pane. */
export const TAB_STRIP_WINDOW_MIN_TABS = 100
// Snap range edges so scrolling re-renders once per block of tabs, not per frame.
const WINDOW_BLOCK = 16

export type TabStripRange = { start: number; end: number }
export type TabWidthsMap = Readonly<Record<string, number>>
export type LiveSlotWidth = { id: string; width: number }

export type TabStripSegment =
  | { kind: 'tabs'; start: number; end: number }
  | { kind: 'gap'; start: number; end: number; width: number }

/** Width of a spacer standing in for `slotCount` unmounted tabs; flex gap supplies the two outer gaps. */
export function computeTabStripGapWidthPx(slotCount: number): number {
  if (slotCount <= 0) {
    return 0
  }
  return slotCount * TAB_STRIP_WINDOW_SLOT_PX + (slotCount - 1) * TAB_STRIP_GAP_PX
}

function hasCustomTabWidths(widths?: TabWidthsMap, liveSlotWidth?: LiveSlotWidth | null): boolean {
  return Boolean(liveSlotWidth || (widths && Object.keys(widths).length > 0))
}

export function unmountedSlotWidth(
  slotId: string | undefined,
  widths?: TabWidthsMap,
  liveSlotWidth?: LiveSlotWidth | null
): number {
  if (slotId !== undefined && liveSlotWidth?.id === slotId) {
    return liveSlotWidth.width
  }
  return (slotId !== undefined ? widths?.[slotId] : undefined) ?? TAB_STRIP_WINDOW_SLOT_PX
}

/** Spacer width for `[start, end)` unmounted slots; flex gap supplies the outer edges. */
export function unmountedGapWidth(
  start: number,
  end: number,
  slotIds?: readonly string[],
  widths?: TabWidthsMap
): number {
  const count = end - start
  if (count <= 0) {
    return 0
  }
  if (!slotIds || !hasCustomTabWidths(widths)) {
    return computeTabStripGapWidthPx(count)
  }
  let width = (count - 1) * TAB_STRIP_GAP_PX
  for (let index = start; index < end; index++) {
    width += unmountedSlotWidth(slotIds[index], widths)
  }
  return width
}

/** Stride offset of `end - start` unmounted slots including their trailing flex gaps. */
export function unmountedSpanStride(
  start: number,
  end: number,
  slotIds?: readonly string[],
  widths?: TabWidthsMap
): number {
  const count = end - start
  if (count <= 0) {
    return 0
  }
  if (!slotIds || !hasCustomTabWidths(widths)) {
    return count * TAB_STRIP_WINDOW_STRIDE_PX
  }
  let width = count * TAB_STRIP_GAP_PX
  for (let index = start; index < end; index++) {
    width += unmountedSlotWidth(slotIds[index], widths)
  }
  return width
}

function snapWindowRange(count: number, rawStart: number, rawEnd: number): TabStripRange {
  const start = Math.max(0, Math.floor(rawStart / WINDOW_BLOCK) * WINDOW_BLOCK)
  const end = Math.min(count, Math.ceil(rawEnd / WINDOW_BLOCK) * WINDOW_BLOCK)
  return { start, end: Math.max(end, Math.min(count, start + WINDOW_BLOCK)) }
}

/** Tabs to mount: the viewport plus one viewport each side; null renders every tab. */
export function computeTabStripRange(
  count: number,
  scrollLeft: number,
  viewportWidth: number,
  slotIds?: readonly string[],
  tabWidthsById?: TabWidthsMap,
  liveSlotWidth?: LiveSlotWidth | null
): TabStripRange | null {
  if (count < TAB_STRIP_WINDOW_MIN_TABS) {
    return null
  }
  if (!slotIds || !hasCustomTabWidths(tabWidthsById, liveSlotWidth)) {
    const perView = Math.max(1, Math.ceil(viewportWidth / TAB_STRIP_WINDOW_STRIDE_PX))
    const first = Math.floor(
      Math.max(0, scrollLeft - TAB_STRIP_INSET_PX) / TAB_STRIP_WINDOW_STRIDE_PX
    )
    return snapWindowRange(count, first - perView, first + 2 * perView)
  }
  const clampedScroll = Math.max(0, scrollLeft)
  const effectiveViewport = Math.max(viewportWidth, TAB_STRIP_WINDOW_STRIDE_PX)
  const windowLeft = Math.max(0, clampedScroll - effectiveViewport)
  const windowRight = clampedScroll + 2 * effectiveViewport
  let cursor = TAB_STRIP_INSET_PX
  let firstIndex = count - 1
  let foundFirst = false
  let lastExclusive = count
  for (let index = 0; index < count; index++) {
    const width = unmountedSlotWidth(slotIds[index], tabWidthsById, liveSlotWidth)
    if (!foundFirst && cursor + width > windowLeft) {
      firstIndex = index
      foundFirst = true
    }
    if (foundFirst && cursor >= windowRight) {
      lastExclusive = index
      break
    }
    cursor += width + TAB_STRIP_GAP_PX
  }
  return snapWindowRange(count, firstIndex, Math.max(lastExclusive, firstIndex + 1))
}

/** Mounted runs and the gaps between them; `keptIndices` stay mounted at their own place in the order. */
export function buildTabStripSegments(
  count: number,
  range: TabStripRange | null,
  keptIndices: readonly number[],
  slotIds?: readonly string[],
  tabWidthsById?: TabWidthsMap
): TabStripSegment[] {
  // Why clamp: the range follows scroll in a layout effect, so the render that closes tabs still holds the old one.
  if (range === null || count < TAB_STRIP_WINDOW_MIN_TABS) {
    return count > 0 ? [{ kind: 'tabs', start: 0, end: count }] : []
  }
  const end = Math.min(range.end, count)
  const runs: [number, number][] = [[Math.min(range.start, end), end]]
  for (const index of keptIndices) {
    if (index >= 0 && index < count) {
      runs.push([index, index + 1])
    }
  }
  runs.sort((a, b) => a[0] - b[0])
  const segments: TabStripSegment[] = []
  let cursor = 0
  for (const [start, end] of runs) {
    if (end <= cursor) {
      continue
    }
    const from = Math.max(start, cursor)
    if (from > cursor) {
      const width = unmountedGapWidth(cursor, from, slotIds, tabWidthsById)
      segments.push({ kind: 'gap', start: cursor, end: from, width })
    }
    const last = segments.at(-1)
    if (last?.kind === 'tabs' && last.end === from) {
      last.end = end
    } else {
      segments.push({ kind: 'tabs', start: from, end })
    }
    cursor = end
  }
  if (cursor < count) {
    const width = unmountedGapWidth(cursor, count, slotIds, tabWidthsById)
    segments.push({ kind: 'gap', start: cursor, end: count, width })
  }
  return segments
}
