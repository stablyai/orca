import { HEX_COLOR_RE } from '../../../../../shared/color/color-validation'
import { hexToRgb, luminance, type Rgba } from '../../../../../shared/color/rgba-contrast'

export const TERMINAL_PANE_SURFACE_TOKEN = '--terminal-pane-surface'
export const TERMINAL_PANE_SCHEME_ATTRIBUTE = 'data-terminal-pane-scheme'

// Why these bounds: tab labels keep the app's --foreground/--muted-foreground, which only clear AA over a surface
// about as dark (or light) as the app's own background. Mid-tone terminals keep the strip on --background.
const DARK_SURFACE_MAX_LUMINANCE = 0.04
const LIGHT_SURFACE_MIN_LUMINANCE = 0.9

const OPAQUE_RGBA_RE =
  /^rgba\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*([0-9]*\.?[0-9]+)\s*\)$/i
const OPAQUE_RGB_RE = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i

function parseOpaqueRgb(background: string): Rgba | null {
  if (HEX_COLOR_RE.test(background) && background.startsWith('#')) {
    return hexToRgb(background)
  }
  const rgbaMatch = OPAQUE_RGBA_RE.exec(background)
  const rgbMatch = rgbaMatch ?? OPAQUE_RGB_RE.exec(background)
  if (!rgbMatch) {
    return null
  }
  if (rgbaMatch && Number(rgbaMatch[4]) !== 1) {
    return null
  }
  const r = Number(rgbMatch[1])
  const g = Number(rgbMatch[2])
  const b = Number(rgbMatch[3])
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) || r > 255 || g > 255 || b > 255) {
    return null
  }
  return [r, g, b, 1]
}

/** The scheme an opaque terminal background can stand in for, or null when the strip must keep --background. */
export function terminalPaneSurfaceScheme(background: string): 'dark' | 'light' | null {
  // Why opaque colors only: a translucent background (terminal opacity < 1) composites differently on the strip's
  // docked backing, and its readability depends on what shows through.
  const rgb = parseOpaqueRgb(background)
  if (!rgb) {
    return null
  }
  const level = luminance(rgb)
  if (level <= DARK_SURFACE_MAX_LUMINANCE) {
    return 'dark'
  }
  if (level >= LIGHT_SURFACE_MIN_LUMINANCE) {
    return 'light'
  }
  return null
}

type SurfaceRoot = Pick<HTMLElement, 'getAttribute' | 'setAttribute' | 'removeAttribute'> & {
  style: Pick<CSSStyleDeclaration, 'getPropertyValue' | 'setProperty' | 'removeProperty'>
}

/** Lets a terminal's tab strip paint the pane's background (main.css); main.css applies it only when the scheme
 *  matches the app's, so a dark terminal in a light app keeps the app strip. */
export function publishTerminalPaneSurface(
  background: string,
  root: SurfaceRoot | null = typeof document === 'undefined' ? null : document.documentElement
): void {
  if (!root) {
    return
  }
  const scheme = terminalPaneSurfaceScheme(background)
  if (!scheme) {
    root.style.removeProperty(TERMINAL_PANE_SURFACE_TOKEN)
    root.removeAttribute(TERMINAL_PANE_SCHEME_ATTRIBUTE)
    return
  }
  if (root.style.getPropertyValue(TERMINAL_PANE_SURFACE_TOKEN) !== background) {
    root.style.setProperty(TERMINAL_PANE_SURFACE_TOKEN, background)
  }
  if (root.getAttribute(TERMINAL_PANE_SCHEME_ATTRIBUTE) !== scheme) {
    root.setAttribute(TERMINAL_PANE_SCHEME_ATTRIBUTE, scheme)
  }
}
