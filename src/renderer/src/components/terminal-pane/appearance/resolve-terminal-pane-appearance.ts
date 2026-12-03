import {
  DEFAULT_TERMINAL_DIVIDER_DARK,
  normalizeColor,
  resolveEffectiveTerminalAppearance
} from '@/lib/terminal/appearance/terminal-theme'
import {
  isTerminalBackgroundLight,
  resolveOpaqueTerminalBackground
} from '../../../../../shared/terminal-themes/terminal-title-contrast'
import type { CSSProperties } from 'react'
import type { ForcedColorsPalette } from '@/lib/terminal/appearance/forced-colors-terminal-theme'
import type { TerminalPaneMobileController } from '../controller/use-terminal-pane-mobile-actions'

export function resolveTerminalPaneAppearance({
  isVisible,
  settings,
  shouldMeasureHiddenStartup,
  systemPrefersDark,
  forcedColors
}: Pick<
  TerminalPaneMobileController,
  'isVisible' | 'settings' | 'shouldMeasureHiddenStartup' | 'systemPrefersDark'
> & { forcedColors: ForcedColorsPalette | null }) {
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
  const terminalDividerStyle: CSSProperties = {
    ['--orca-terminal-divider-color' as string]:
      effectiveAppearance?.dividerColor ?? DEFAULT_TERMINAL_DIVIDER_DARK,
    ['--orca-terminal-divider-color-strong' as string]: normalizeColor(
      effectiveAppearance?.dividerColor,
      DEFAULT_TERMINAL_DIVIDER_DARK
    )
  }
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
