import { HEX_COLOR_RE } from '../../../../../shared/color/color-validation'
import { hexToRgb, luminance } from '../../../../../shared/color/rgba-contrast'

export const TERMINAL_PANE_SURFACE_TOKEN = '--terminal-pane-surface'
export const TERMINAL_PANE_SCHEME_ATTRIBUTE = 'data-terminal-pane-scheme'

// Why these bounds: tab labels keep the app's --foreground/--muted-foreground, which only clear AA over a surface
// about as dark (or light) as the app's own background. Mid-tone terminals keep the strip on --background.
const DARK_SURFACE_MAX_LUMINANCE = 0.04
const LIGHT_SURFACE_MIN_LUMINANCE = 0.9

/** The scheme an opaque terminal background can stand in for, or null when the strip must keep --background. */
export function terminalPaneSurfaceScheme(background: string): 'dark' | 'light' | null {
  // Why opaque hex only: an rgba background (terminal opacity) composites differently on the strip's docked
  // backing, and its readability depends on what shows through.
  if (!HEX_COLOR_RE.test(background) || !background.startsWith('#')) {
    return null
  }
  const level = luminance(hexToRgb(background))
  if (level <= DARK_SURFACE_MAX_LUMINANCE) {
    return 'dark'
  }
  if (level >= LIGHT_SURFACE_MIN_LUMINANCE) {
    return 'light'
  }
  return null
}

type SurfaceRoot = Pick<HTMLElement, 'style' | 'getAttribute' | 'setAttribute' | 'removeAttribute'>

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
