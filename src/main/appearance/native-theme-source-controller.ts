import type { PortalColorScheme } from './linux-portal-color-scheme'

type ThemeSource = 'system' | 'light' | 'dark'

/** Resolves the "system" theme from a desktop color-scheme watcher (the Linux XDG portal) while
 *  one reports a value, and leaves it to Electron otherwise. */
export function createNativeThemeSourceController(
  nativeTheme: { themeSource: ThemeSource },
  watchSystemColorScheme: ((onChange: (scheme: PortalColorScheme) => void) => () => void) | null
) {
  let source: ThemeSource = 'system'
  let systemScheme: PortalColorScheme = null
  let stopWatching: (() => void) | null = null

  const apply = () => {
    nativeTheme.themeSource = source === 'system' ? (systemScheme ?? 'system') : source
  }

  return (theme: ThemeSource) => {
    source = theme
    if (theme === 'system' && watchSystemColorScheme && !stopWatching) {
      try {
        stopWatching = watchSystemColorScheme((scheme) => {
          systemScheme = scheme
          apply()
        })
      } catch {
        stopWatching = null
      }
    } else if (theme !== 'system' && stopWatching) {
      stopWatching()
      stopWatching = null
      systemScheme = null
    }
    apply()
  }
}
