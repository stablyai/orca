import type { MeasureTabTitle } from './activity-bar/activity-bar-overflow'

let context: OffscreenCanvasRenderingContext2D | null | undefined
let fontLoaded = false

/** A labeled tab's title as drawn, so the strip shows every title exactly while they fit. */
export const measureTabTitle: MeasureTabTitle = (title) => {
  if (context === undefined) {
    context =
      typeof OffscreenCanvas === 'undefined' ? null : new OffscreenCanvas(1, 1).getContext('2d')
  }
  if (!context) {
    return null
  }
  if (!fontLoaded) {
    const style = getComputedStyle(document.body)
    context.font = `500 12px ${style.fontFamily}`
    context.letterSpacing = style.letterSpacing
    fontLoaded = document.fonts?.status === 'loaded'
  }
  // Blink lays out text in 1/64px increments. Rounding every label to a pixel hides tabs that fit.
  return Math.ceil(context.measureText(title).width * 64) / 64
}
