import type { BrowserWindow } from 'electron'

export function createMacAppActivationHandler(options: {
  getWindow: () => BrowserWindow | null
  requestActivation: () => void
}): () => void {
  return () => {
    const window = options.getWindow()
    // Refocusing a visible macOS window can race its scene-backed Space transition; hidden or minimized windows still need reveal on Dock click.
    if (!window || window.isDestroyed() || !window.isVisible() || window.isMinimized()) {
      options.requestActivation()
    }
  }
}
