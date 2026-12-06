import { getMobileColorScheme, type MobileColorScheme } from '../../theme/mobile-theme'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import { darkColors, lightColors, type UiColors } from './tokens'

export function uiColorsForScheme(scheme: MobileColorScheme): UiColors {
  return scheme === 'dark' ? darkColors : lightColors
}

// For props that take a colour value rather than a className: icons, placeholders, spinners.
export function useUiColors(): UiColors {
  return uiColorsForScheme(useMobileColorScheme())
}

// For event handlers and effects; render code reads useUiColors() so React Compiler sees the scheme.
export function getUiColors(): UiColors {
  return uiColorsForScheme(getMobileColorScheme())
}
