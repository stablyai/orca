import { getMobileColorScheme, subscribeMobileColorScheme } from '../../theme/mobile-theme'
import { setUiSchemeTarget } from './ui-scheme-target'

// The app's appearance store stays the one owner of the scheme; className styles follow it.
export function startUiSchemeSync(): () => void {
  const apply = (): void => {
    setUiSchemeTarget(getMobileColorScheme())
  }
  apply()
  return subscribeMobileColorScheme(apply)
}
