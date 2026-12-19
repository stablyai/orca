import {
  PLUGIN_THEME_COMPOSER_CARET_WIDTH,
  type PluginThemeComposer
} from '../../../../shared/plugins/artifacts/plugin-theme-composer'

const PROPERTIES = [
  '--orca-composer-caret-color',
  '--orca-composer-caret-width',
  '--orca-composer-focus-edge-color',
  '--orca-composer-focus-edge-glow'
] as const

type ComposerProperty = (typeof PROPERTIES)[number]

export type ThemeComposerPaint = {
  properties: Partial<Record<ComposerProperty, string>>
  smoothCaret: boolean
  focusEdge: boolean
  runningEdge: boolean
  pulse: boolean
}

/** The CSS custom properties and switches native-chat-appearance.css reads for a theme's `composer`; none when absent.
 *  Motion (smooth caret, pulse) is off under reduced motion; the pulse also holds while the window is
 *  inactive. The running edge itself stays whenever the theme asks for it. */
export function themeComposerPaint(
  composer: PluginThemeComposer | undefined,
  motion: { reduceMotion: boolean; windowActive: boolean }
): ThemeComposerPaint {
  const caret = composer?.caret
  const edge = composer?.focusEdge
  const properties: ThemeComposerPaint['properties'] = {}
  if (caret?.color) {
    properties['--orca-composer-caret-color'] = caret.color
  }
  if (caret?.style === 'smooth' && !motion.reduceMotion) {
    properties['--orca-composer-caret-width'] =
      `${caret.width ?? PLUGIN_THEME_COMPOSER_CARET_WIDTH.default}px`
  }
  if (edge) {
    properties['--orca-composer-focus-edge-color'] = edge.color ?? 'var(--ring)'
    properties['--orca-composer-focus-edge-glow'] = `${Math.round((edge.glow ?? 0) * 100)}%`
  }
  return {
    properties,
    smoothCaret: caret?.style === 'smooth' && !motion.reduceMotion,
    focusEdge: edge !== undefined,
    runningEdge: edge?.whileRunning === 'pulse',
    pulse: edge?.whileRunning === 'pulse' && !motion.reduceMotion && motion.windowActive
  }
}

/** Paints (or clears) the theme's composer look on the root; see native-chat-appearance.css. */
export function applyThemeComposer(
  paint: ThemeComposerPaint,
  root: HTMLElement = document.documentElement
): void {
  for (const property of PROPERTIES) {
    const value = paint.properties[property]
    if (value === undefined) {
      root.style.removeProperty(property)
    } else {
      root.style.setProperty(property, value)
    }
  }
  root.toggleAttribute('data-theme-composer-smooth-caret', paint.smoothCaret)
  root.toggleAttribute('data-theme-composer-focus-edge', paint.focusEdge)
  root.toggleAttribute('data-theme-composer-running-edge', paint.runningEdge)
  root.toggleAttribute('data-theme-composer-pulse', paint.pulse)
}
