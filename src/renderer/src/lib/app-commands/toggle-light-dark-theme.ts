import { applyDocumentTheme, resolveDocumentTheme } from '@/app-shell/appearance/document-theme'
import { resolvePaintedTheme } from '@/app-shell/appearance/terminal-app-theme'
import { useAppStore } from '@/store/index'

let pending: { theme: 'light' | 'dark' } | null = null

/** Sets the Appearance theme to the opposite mode; from System, the opposite of the OS mode. */
export function toggleLightDarkTheme(): void {
  const { settings, updateSettings } = useAppStore.getState()
  if (!settings) {
    return
  }
  // Why pending: the store updates only after the write, so a quick second press would repeat the first.
  // Why not the painted mode: Match Terminal can paint both modes alike, which would stick the toggle.
  const current = pending?.theme ?? settings.theme
  const request = { theme: resolveDocumentTheme(current) ? 'light' : 'dark' } as const
  pending = request
  applyDocumentTheme(resolvePaintedTheme(settings, request.theme))
  void updateSettings(request).then(() => {
    if (pending === request) {
      pending = null
      // Why: updateSettings swallows failures, which would leave the unsaved theme painted.
      applyDocumentTheme(resolvePaintedTheme(useAppStore.getState().settings))
    }
  })
}
