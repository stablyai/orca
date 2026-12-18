import type { OpenInMainWindowRequest } from '../../../../../shared/window-ownership/main-window-view-request'

/** Route an app-wide surface request (Settings, Tasks, Automations, etc.) from a secondary window to main. */
export function routeAppViewToMainWindow(request: OpenInMainWindowRequest): void {
  const open = typeof window !== 'undefined' ? window.api?.ui?.openInMainWindow : undefined
  if (!open) {
    return
  }
  void open(request).catch((error: unknown) => {
    console.warn('[ownership] Failed to open view in main window:', error)
  })
}
