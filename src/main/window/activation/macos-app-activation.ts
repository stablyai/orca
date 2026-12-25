import type { BrowserWindow } from 'electron'
import { isWindowlessLaunch } from './foreground-activation-policy'

export function createMacAppActivationHandler(options: {
  getWindow: () => BrowserWindow | null
  requestActivation: () => void
}): () => void {
  return () => {
    const window = options.getWindow()
    // Refocusing a macOS window can race its scene-backed Space transition, unless still hidden from launch.
    if (!window || window.isDestroyed() || isWindowlessLaunch()) {
      options.requestActivation()
    }
  }
}
