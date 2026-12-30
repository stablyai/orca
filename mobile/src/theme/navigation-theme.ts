import { DarkTheme, DefaultTheme, type Theme } from 'expo-router'
import { paletteForScheme, type MobileColorScheme } from './mobile-theme'

function themeFor(scheme: MobileColorScheme): Theme {
  const base = scheme === 'dark' ? DarkTheme : DefaultTheme
  return {
    ...base,
    // Native stacks paint their container with this; it shows at the rounded corners of iOS push/pop.
    colors: { ...base.colors, background: paletteForScheme(scheme).bgBase }
  }
}

const themes: Record<MobileColorScheme, Theme> = {
  dark: themeFor('dark'),
  light: themeFor('light')
}

export function navigationThemeForScheme(scheme: MobileColorScheme): Theme {
  return themes[scheme]
}
