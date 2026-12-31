import { LENS_BLEED, LENS_EDGE, lensFilter } from './lens-filter.web'
import type { LensPose } from './lens-motion'

type LensPart =
  | 'bar'
  | 'ground'
  | 'veil'
  | 'pill'
  | 'row'
  | 'lens'
  | 'bend'
  | 'still'
  | 'sharp'
  | 'base'
  | 'copy'
export type LensNodes = Partial<Record<LensPart, HTMLElement>>

// Measured from iOS 27.2's own bars: a held bar grows about 15 pt whatever its width, and the lens
// stands past the pill by about 11 pt at the ends and 9 above and below.
const SWELL_PX = 15
const LENS_REACH = { x: 11, y: 9 } as const
const ITEM_ZOOM = 1.1
/** The bar's ends show pulled in under the lens; its top and bottom stay clear of a tall item's badge. */
const BASE_ZOOM = { x: 0.93, y: 1 } as const

/** Between pixels, text goes soft. */
const onPixel = (at: number): number =>
  Math.round(at * window.devicePixelRatio) / window.devicePixelRatio

export function lensRefs(nodes: LensNodes): Record<LensPart, (node: unknown) => void> {
  const ref = (part: LensPart) => (node: unknown) => {
    nodes[part] = node instanceof HTMLElement ? node : undefined
  }
  return {
    bar: ref('bar'),
    ground: ref('ground'),
    veil: ref('veil'),
    pill: ref('pill'),
    row: ref('row'),
    lens: ref('lens'),
    bend: ref('bend'),
    still: ref('still'),
    sharp: ref('sharp'),
    base: ref('base'),
    copy: ref('copy')
  }
}

/** Writes the lens and the bar's layers straight to their elements, once a frame. */
export function createLensPainter(nodes: LensNodes, readPadding: () => number) {
  let size = { width: 0, height: 0 }
  /** How far the finger pulls the whole bar past its end. */
  let pull = 0
  const setPull = (next: number): void => {
    pull = next
  }

  /** Sizes the lens for the pill it grows from; its copy of the row matches the bar. */
  const fit = (width: number): void => {
    const { bar, row, lens, bend, still, sharp, base, copy } = nodes
    if (!bar || !row || !lens || !bend || !still || !sharp || !base || !copy) {
      return
    }
    const next = {
      width: Math.round(width + 2 * LENS_REACH.x),
      height: Math.round(row.offsetHeight + 2 * LENS_REACH.y)
    }
    for (const layer of [base, copy, sharp]) {
      layer.style.width = `${bar.offsetWidth}px`
      layer.style.height = `${bar.offsetHeight}px`
      layer.style.transformOrigin = '0 0'
    }
    if (next.width === size.width && next.height === size.height) {
      return
    }
    size = next
    lens.style.width = `${next.width}px`
    lens.style.height = `${next.height}px`
    lens.style.borderRadius = `${next.height / 2}px`
    bend.style.left = `${-LENS_BLEED}px`
    bend.style.top = `${-LENS_BLEED}px`
    bend.style.width = `${next.width + 2 * LENS_BLEED}px`
    bend.style.height = `${next.height + 2 * LENS_BLEED}px`
    still.style.left = `${LENS_EDGE}px`
    still.style.top = `${LENS_EDGE}px`
    still.style.width = `${next.width - 2 * LENS_EDGE}px`
    still.style.height = `${next.height - 2 * LENS_EDGE}px`
    still.style.borderRadius = `${next.height / 2 - LENS_EDGE}px`
    bend.style.filter = lensFilter(next.width, next.height)
  }

  const draw = (pose: LensPose): void => {
    const { bar, ground, veil, pill, row, lens, base, copy, sharp } = nodes
    if (!bar || !ground || !veil || !pill || !row || !lens || !base || !copy || !sharp) {
      return
    }
    const padding = readPadding()
    const lift = pose.lift
    pill.style.width = `${pose.width}px`
    pill.style.transform = `translateX(${pose.x}px) scale(${1 + lift * 0.1})`
    pill.style.opacity = String(Math.max(0, 1 - lift * 1.6))
    veil.style.opacity = String(Math.min(lift, 1))
    const swell = 1 + (SWELL_PX / bar.offsetWidth) * lift
    bar.style.transform = lift > 0 && pull !== 0 ? `translateX(${pull * lift}px)` : ''
    ground.style.transform = lift > 0 ? `scale(${swell})` : ''
    lens.style.visibility = lift > 0.01 ? 'visible' : 'hidden'
    if (lift <= 0.01) {
      return
    }
    // Glass being pushed along: longer and flatter the faster it goes.
    const push = Math.min(Math.abs(pose.speed) / 5200, 0.2)
    const middle = padding + pose.x + pose.width / 2
    const wide = (pose.width / size.width) * (1 - lift) + lift + push
    const tall = (row.offsetHeight / size.height) * (1 - lift) + lift - push * 0.45
    lens.style.opacity = String(Math.min(1, lift * 2.4))
    lens.style.transform = `translate(${onPixel(middle - size.width / 2)}px, ${onPixel(bar.offsetHeight / 2 - size.height / 2)}px) scale(${wide}, ${tall})`
    for (const [layer, zoom, offset] of [
      [base, { x: BASE_ZOOM.x * swell, y: BASE_ZOOM.y * swell }, 0],
      [copy, { x: ITEM_ZOOM, y: ITEM_ZOOM }, LENS_BLEED],
      [sharp, { x: ITEM_ZOOM, y: ITEM_ZOOM }, -LENS_EDGE]
    ] as const) {
      layer.style.transform = `translate(${offset + size.width / 2 - middle * zoom.x}px, ${offset + size.height / 2 - (bar.offsetHeight / 2) * zoom.y}px) scale(${zoom.x}, ${zoom.y})`
    }
  }

  return { fit, draw, setPull }
}
