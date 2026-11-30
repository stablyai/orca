import { useSyncExternalStore } from 'react'
import { browserColorProbe } from '../../../../shared/color/browser-color-probe'
import { luminance, rgbaToHex } from '../../../../shared/color/rgba-contrast'
import type { ForcedColorsPalette } from '@/lib/terminal/appearance/forced-colors-terminal-theme'

const subscribers = new Set<() => void>()
let queries: MediaQueryList[] | null = null
// undefined = stale; null = forced colors off.
let cached: ForcedColorsPalette | null | undefined

function watchQueries(): MediaQueryList[] {
  if (queries) {
    return queries
  }
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return []
  }
  // Why the scheme query too: switching high-contrast themes keeps forced colors on but flips it.
  queries = ['(forced-colors: active)', '(prefers-color-scheme: dark)'].map((query) =>
    window.matchMedia(query)
  )
  // Why never removed: two app-lifetime listeners keep the cache honest without subscribers.
  for (const query of queries) {
    query.addEventListener('change', () => {
      cached = undefined
      for (const subscriber of subscribers) {
        subscriber()
      }
    })
  }
  return queries
}

function readSystemColors(): ForcedColorsPalette | null {
  const probe = document.createElement('div')
  // Why forced-color-adjust none: otherwise the UA rewrites the probe's colors before we read them.
  probe.style.cssText =
    'position:fixed;visibility:hidden;pointer-events:none;forced-color-adjust:none;' +
    'color:CanvasText;background-color:Canvas;border-left-color:Highlight;border-right-color:HighlightText'
  document.documentElement.appendChild(probe)
  const style = getComputedStyle(probe)
  const [canvas, canvasText, highlight, highlightText] = [
    style.backgroundColor,
    style.color,
    style.borderLeftColor,
    style.borderRightColor
  ].map(browserColorProbe)
  probe.remove()
  if (!canvas || !canvasText || !highlight || !highlightText) {
    return null
  }
  return {
    dark: luminance(canvas) < 0.5,
    canvas: rgbaToHex(canvas),
    canvasText: rgbaToHex(canvasText),
    highlight: rgbaToHex(highlight),
    highlightText: rgbaToHex(highlightText)
  }
}

/** The OS high-contrast colors while forced colors are active, else null. */
export function getForcedColorsPalette(): ForcedColorsPalette | null {
  if (cached !== undefined) {
    return cached
  }
  const [forced] = watchQueries()
  cached = forced?.matches ? readSystemColors() : null
  return cached
}

function subscribe(onChange: () => void): () => void {
  watchQueries()
  subscribers.add(onChange)
  return () => {
    subscribers.delete(onChange)
  }
}

export function useForcedColorsPalette(): ForcedColorsPalette | null {
  return useSyncExternalStore(subscribe, getForcedColorsPalette, () => null)
}
