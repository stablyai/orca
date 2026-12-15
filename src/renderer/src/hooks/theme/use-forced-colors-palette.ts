import { useSyncExternalStore } from 'react'
import { browserColorProbe } from '../../../../shared/color/browser-color-probe'
import { rgbaToHex } from '../../../../shared/color/rgba-contrast'
import { isTerminalBackgroundLight } from '../../../../shared/terminal-themes/terminal-title-contrast'
import type { ForcedColorsPalette } from '@/lib/terminal/appearance/forced-colors-terminal-theme'

const subscribers = new Set<() => void>()
let forcedQuery: MediaQueryList | null | undefined
// undefined = stale; null = forced colors off.
let cached: ForcedColorsPalette | null | undefined

function notify(): void {
  for (const subscriber of subscribers) {
    subscriber()
  }
}

function invalidate(): void {
  cached = undefined
  notify()
}

// Why focus: a switch between two contrast themes of the same polarity flips no media query,
// and changing it takes the user to the OS settings, so re-read when Orca gets focus back.
function refreshOnFocus(): void {
  if (!forcedQuery?.matches) {
    return
  }
  const next = readSystemColors()
  if (!samePalette(next, cached ?? null)) {
    cached = next
    notify()
  }
}

function watchForcedColors(): MediaQueryList | null {
  if (forcedQuery !== undefined) {
    return forcedQuery
  }
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    forcedQuery = null
    return null
  }
  forcedQuery = window.matchMedia('(forced-colors: active)')
  // Why never removed: app-lifetime listeners keep the cache honest without subscribers.
  forcedQuery.addEventListener('change', invalidate)
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', invalidate)
  window.addEventListener('focus', refreshOnFocus)
  return forcedQuery
}

function readSystemColors(): ForcedColorsPalette | null {
  const root = typeof document === 'undefined' ? null : document.documentElement
  if (!root) {
    return null
  }
  const probe = document.createElement('div')
  // Why forced-color-adjust none: otherwise the UA rewrites the probe's colors before we read them.
  // Why color-scheme: the root pins the app theme's scheme; system colors must follow the OS one.
  probe.style.cssText =
    'position:fixed;visibility:hidden;pointer-events:none;forced-color-adjust:none;' +
    'color-scheme:light dark;color:CanvasText;background-color:Canvas;' +
    'border-left-color:Highlight;border-right-color:HighlightText'
  root.appendChild(probe)
  let values: string[]
  try {
    const style = getComputedStyle(probe)
    values = [style.backgroundColor, style.color, style.borderLeftColor, style.borderRightColor]
  } finally {
    probe.remove()
  }
  const [canvas, canvasText, highlight, highlightText] = values.map((value) => {
    const rgba = browserColorProbe(value)
    return rgba ? rgbaToHex(rgba) : null
  })
  if (!canvas || !canvasText || !highlight || !highlightText) {
    return null
  }
  return {
    dark: !isTerminalBackgroundLight(canvas),
    canvas,
    canvasText,
    highlight,
    highlightText
  }
}

function samePalette(a: ForcedColorsPalette | null, b: ForcedColorsPalette | null): boolean {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      a.canvas === b.canvas &&
      a.canvasText === b.canvasText &&
      a.highlight === b.highlight &&
      a.highlightText === b.highlightText)
  )
}

/** The OS high-contrast colors while forced colors are active, else null. */
export function getForcedColorsPalette(): ForcedColorsPalette | null {
  if (cached !== undefined) {
    return cached
  }
  cached = watchForcedColors()?.matches ? readSystemColors() : null
  return cached
}

function subscribe(onChange: () => void): () => void {
  watchForcedColors()
  subscribers.add(onChange)
  return () => {
    subscribers.delete(onChange)
  }
}

export function useForcedColorsPalette(): ForcedColorsPalette | null {
  return useSyncExternalStore(subscribe, getForcedColorsPalette, () => null)
}
