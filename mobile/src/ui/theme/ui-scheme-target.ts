import { colorScheme } from 'react-native-css'
import type { MobileColorScheme } from '../../theme/mobile-theme'

// react-native-css resolves the theme's prefers-color-scheme variables from this value.
export function setUiSchemeTarget(scheme: MobileColorScheme): void {
  colorScheme.set(scheme)
}
