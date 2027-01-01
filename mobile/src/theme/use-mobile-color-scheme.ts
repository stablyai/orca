import { createContext, useContext, useSyncExternalStore } from 'react'
import {
  getMobileColorScheme,
  paletteForScheme,
  subscribeMobileColorScheme,
  type MobileColorScheme,
  type MobilePalette
} from './mobile-theme'

/** For parts on a ground of their own, such as a terminal's; null is the app's scheme. */
export const GroundColorSchemeContext = createContext<MobileColorScheme | null>(null)

export function useMobileColorScheme(): MobileColorScheme {
  const app = useSyncExternalStore(subscribeMobileColorScheme, getMobileColorScheme)
  return useContext(GroundColorSchemeContext) ?? app
}

// One frozen palette per scheme, so a scheme change is a new value React Compiler can track.
export function useMobileColors(): MobilePalette {
  return paletteForScheme(useMobileColorScheme())
}
