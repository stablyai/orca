import type { App } from 'electron'
import { URL_SCHEME } from '../../../shared/app-lifecycle/identity/product-identity'

/**
 * Registers `kairo://` with Windows, which NSIS installs leave unregistered; macOS reads it from
 * Info.plist and Linux packages from the desktop entry. Only packaged desktop launches register,
 * so dev, test and serve runs never take over the machine's handler.
 *
 * `orca://` is deliberately never registered: it stays Orca's. Kairo still parses the specific
 * `orca://` links it can honour (pairing offers, plugin imports) when they are opened explicitly.
 */
export function registerKairoProtocolClient(
  app: Pick<App, 'isPackaged' | 'isDefaultProtocolClient' | 'setAsDefaultProtocolClient'>,
  options: { platform: NodeJS.Platform; desktopLaunch: boolean }
): boolean {
  if (options.platform !== 'win32' || !app.isPackaged || !options.desktopLaunch) {
    return false
  }
  if (app.isDefaultProtocolClient(URL_SCHEME)) {
    return false
  }
  try {
    return app.setAsDefaultProtocolClient(URL_SCHEME)
  } catch (error) {
    console.warn(`[protocol] Failed to register ${URL_SCHEME}:// links:`, error)
    return false
  }
}
