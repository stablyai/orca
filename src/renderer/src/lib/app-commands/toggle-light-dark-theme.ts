import { applyDocumentTheme, resolveDocumentTheme } from '@/app-shell/appearance/document-theme'
import { resolvePaintedTheme } from '@/app-shell/appearance/terminal-app-theme'
import { useAppStore } from '@/store/index'

/** Sets the Appearance theme to the opposite mode; from System, the opposite of the OS mode. */
export function toggleLightDarkTheme(): void {
  const { settings, updateSettings } = useAppStore.getState()
  if (!settings) {
    return
  }
  // Why not the painted mode: Match Terminal can paint both modes alike, which would stick the toggle.
  const theme = resolveDocumentTheme(settings.theme) ? 'light' : 'dark'
  void updateSettings({ theme })
  applyDocumentTheme(resolvePaintedTheme(settings, theme))
}
