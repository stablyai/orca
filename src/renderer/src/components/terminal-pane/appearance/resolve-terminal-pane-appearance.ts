import {
  DEFAULT_TERMINAL_DIVIDER_DARK,
  resolveEffectiveTerminalAppearance,
  type EffectiveTerminalAppearance
} from '@/lib/terminal/appearance/terminal-theme'
import {
  isTerminalBackgroundLight,
  resolveOpaqueTerminalBackground
} from '../../../../../shared/terminal-themes/terminal-title-contrast'
import type { CSSProperties } from 'react'
import type { ForcedColorsPalette } from '@/lib/terminal/appearance/forced-colors-terminal-theme'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'

// How far a hovered or dragged divider moves toward the mode's contrast color.
const DIVIDER_STRONG_MIX = 40

/** Divider line colors for the pane root: the setting at rest, a stronger step on hover and drag. */
export function terminalDividerColors(
  appearance: Pick<EffectiveTerminalAppearance, 'dividerColor' | 'mode' | 'forcedColors'> | null
): Record<'--orca-terminal-divider-color' | '--orca-terminal-divider-color-strong', string> {
  // Why: forced colors need a system color in every state; a configured color can match the OS canvas.
  if (appearance?.forcedColors) {
    return {
      '--orca-terminal-divider-color': 'CanvasText',
      '--orca-terminal-divider-color-strong': 'Highlight'
    }
  }
  const color = appearance?.dividerColor ?? DEFAULT_TERMINAL_DIVIDER_DARK
  const toward = appearance?.mode === 'light' ? 'black' : 'white'
  return {
    '--orca-terminal-divider-color': color,
    '--orca-terminal-divider-color-strong': `color-mix(in srgb, ${toward} ${DIVIDER_STRONG_MIX}%, ${color})`
  }
}

export function resolveTerminalPaneAppearance({
  tabSurface,
  config,
  launch,
  preferences,
  forcedColors
}: Pick<TerminalPaneGroups, 'tabSurface' | 'config' | 'launch' | 'preferences'> & {
  forcedColors: ForcedColorsPalette | null
}) {
  const { isVisible } = tabSurface
  const { settings } = config
  const { shouldMeasureHiddenStartup } = launch
  const { systemPrefersDark } = preferences
  const effectiveAppearance = settings
    ? resolveEffectiveTerminalAppearance(settings, systemPrefersDark, forcedColors)
    : null
  const terminalBackground = effectiveAppearance?.theme?.background
  // Why: forced colors paint the terminal opaque, so the title matches the OS canvas.
  const backgroundOpacity = effectiveAppearance?.forcedColors
    ? undefined
    : settings?.terminalBackgroundOpacity
  const titleUsesLightSurface = isTerminalBackgroundLight(terminalBackground, {
    appSurface: effectiveAppearance?.mode,
    backgroundOpacity
  })
  const paneTitleBackground =
    resolveOpaqueTerminalBackground(terminalBackground, {
      appSurface: effectiveAppearance?.mode,
      backgroundOpacity
    }) ?? (titleUsesLightSurface ? '#ffffff' : '#000000')
  const terminalContentVisible = isVisible || shouldMeasureHiddenStartup
  const hiddenStartupStyle: CSSProperties = shouldMeasureHiddenStartup
    ? { opacity: 0, pointerEvents: 'none' }
    : {}
  // Shared so sibling overlays, which do not inherit from the pane root, can paint
  // the same divider line as a split.
  // Why: widen to an index signature; CSSProperties rejects a record of only custom properties.
  const dividerColors: Record<string, string> = terminalDividerColors(effectiveAppearance)
  const terminalDividerStyle: CSSProperties = dividerColors
  const terminalContainerStyle: CSSProperties = {
    display: terminalContentVisible ? 'flex' : 'none',
    overflow: 'hidden',
    ...hiddenStartupStyle,
    ...terminalDividerStyle
  }
  return {
    effectiveAppearance,
    terminalBackground,
    titleUsesLightSurface,
    paneTitleBackground,
    terminalContentVisible,
    hiddenStartupStyle,
    terminalContainerStyle,
    terminalDividerStyle
  }
}
