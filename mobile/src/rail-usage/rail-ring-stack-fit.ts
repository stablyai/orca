/** How a column of usage rings fits a band of the rail. */
export type RailRingStackFit = {
  /** Smaller rings when tightening gaps alone cannot fit the complete stack. */
  diameter?: number
  /** Top padding above the leading control (or first ring); tightens with gaps when `tightenTop` is set. */
  paddingTop: number
  /** Clear space from a ring's percent label (or leading control) to the next ring's arc. */
  clearGap: number
  /** Layout gap between ring boxes: the label's overhang plus the clear gap below it. */
  gap: number
  /** Layout padding after the last ring box, its label's overhang included. */
  paddingBottom: number
  /** True when the rings overflow the band and scroll across its full height. */
  scrollable: boolean
  /** Distance between ring tops. */
  pitch: number
}

/**
 * A ring's full height runs to the bottom of the percent label under it, and every gap is measured
 * from there to the next ring's arc, so no label ever touches the next ring. Keeps the natural
 * spacing when every ring fits. Otherwise it tightens the gaps, then scales rings down to `minRing`.
 * If they still do not fit, the scroller fills the entire band at `minGap` so no dead space sits
 * above the jump controls or composer.
 * When `leadingHeight` is set (a fixed control above the rings' scroller), its height and its clear gap
 * above the first ring share the same budget and spacing as the gaps between rings.
 */
export function railRingStackFit(args: {
  count: number
  /** The band's height; null before it is measured. */
  room: number | null
  ring: number
  /** How far a ring's percent label hangs below its box. */
  overhang: number
  /** Clear space from a label's bottom to the next ring's top. */
  gap: number
  minGap: number
  paddingTop: number
  /** Clear space below the last label. */
  paddingBottom: number
  /** Bottom edge fade height; reserved below the last label when scrolled to the end. */
  peek: number
  /** Height of a fixed control above the rings' scroller (0 overhang); 0 when absent. */
  leadingHeight?: number
  /** Tighten top padding alongside inter-item gaps (used below a rail Back button, not under the status glyph). */
  tightenTop?: boolean
  /** Smallest readable ring; omit to keep the ring's size when the stack must scroll. */
  minRing?: number
}): RailRingStackFit {
  const {
    count,
    room,
    ring,
    overhang,
    gap,
    minGap,
    paddingTop,
    paddingBottom,
    peek,
    leadingHeight = 0,
    tightenTop = false,
    minRing = ring
  } = args
  const item = ring + overhang
  const hasLeading = leadingHeight > 0
  const layout = (
    top: number,
    clear: number,
    endClear: number,
    scrollable: boolean
  ): RailRingStackFit => ({
    paddingTop: top,
    clearGap: clear,
    gap: clear + overhang,
    paddingBottom: endClear + overhang,
    scrollable,
    pitch: item + clear
  })
  // A lone ring has no gap to share unless a leading control adds one. It can still shrink to minRing.
  const gapCount = hasLeading ? count : count - 1
  if (room === null || count <= 0) {
    return layout(paddingTop, gap, paddingBottom, false)
  }
  const items = leadingHeight + count * item
  const gaps = Math.max(gapCount, 0) * gap
  if (paddingTop + items + gaps + paddingBottom <= room) {
    return layout(paddingTop, gap, paddingBottom, false)
  }
  const tightBottom = Math.min(paddingBottom, 2)
  const effectiveTop = tightenTop ? Math.min(paddingTop, minGap) : paddingTop
  if (gapCount > 0) {
    const tightGap = tightenTop
      ? Math.floor((room - items - tightBottom) / (gapCount + 1))
      : Math.floor((room - paddingTop - items - tightBottom) / gapCount)
    if (tightGap >= minGap) {
      const clear = Math.min(gap, tightGap)
      return layout(
        tightenTop ? Math.min(paddingTop, clear) : paddingTop,
        clear,
        tightBottom,
        false
      )
    }
  } else if (effectiveTop + items + tightBottom <= room) {
    return layout(effectiveTop, gap, tightBottom, false)
  }
  const diameter = Math.floor(
    (room - effectiveTop - leadingHeight - Math.max(gapCount, 0) * minGap - tightBottom) /
      (count * (1 + overhang / ring))
  )
  if (diameter >= minRing && diameter < ring) {
    return {
      ...railRingStackFit({
        ...args,
        ring: diameter,
        overhang: overhang * (diameter / ring),
        minRing: diameter
      }),
      diameter
    }
  }
  // Fill the full band and scroll smoothly; reserve `peek` at the end so the last label clears the bottom fade.
  return layout(effectiveTop, minGap, peek, true)
}
