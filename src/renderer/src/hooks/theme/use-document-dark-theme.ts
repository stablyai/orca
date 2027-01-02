import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useSystemPrefersDark } from '@/hooks/theme/use-system-prefers-dark'
import { resolvePaintedDark } from '@/app-shell/appearance/terminal-app-theme'
import { usePluginViewCaptureStore } from '@/store/plugins/capture/plugin-view-capture'

/** The mode the Appearance setting asks for; it picks the app and terminal theme slots. */
export function useSettingsDarkTheme(): boolean {
  const theme = useAppStoreKey('settings', (settings) => settings?.theme ?? 'system')
  const systemPrefersDark = useSystemPrefersDark()
  // `orca plugin shot --theme` paints the other mode for one capture, leaving the setting alone.
  const captureDark = usePluginViewCaptureStore((s) => s.dark)
  return captureDark ?? (theme === 'system' ? systemPrefersDark : theme === 'dark')
}

/** The mode Orca is painted in: the requested one, unless Match Terminal follows a terminal
 *  theme of the other mode. */
export function useDocumentDarkTheme(): boolean {
  const requestedDark = useSettingsDarkTheme()
  const systemPrefersDark = useSystemPrefersDark()
  const captureDark = usePluginViewCaptureStore((s) => s.dark)
  const paintedDark = useAppStoreKey('settings', (settings) =>
    resolvePaintedDark(settings, requestedDark, systemPrefersDark)
  )
  return captureDark ?? paintedDark
}
