import { resolveEffectiveTerminalAppearance } from '@/lib/terminal/appearance/terminal-theme'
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
  const terminalContainerStyle: CSSProperties = {
    display: terminalContentVisible ? 'flex' : 'none',
    overflow: 'hidden',
    ...hiddenStartupStyle
  }
  return {
    effectiveAppearance,
    terminalBackground,
    titleUsesLightSurface,
    paneTitleBackground,
    terminalContentVisible,
    hiddenStartupStyle,
    terminalContainerStyle
  }
}
