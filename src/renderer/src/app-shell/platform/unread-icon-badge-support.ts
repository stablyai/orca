import { getRendererAppPlatform } from './renderer-app-platform'
import { isWebClientLocation } from './web-client-location'

/** Mirrors the main process's supportsDockBadge; a web client has no app icon to badge. */
export function supportsUnreadIconBadge(): boolean {
  if (isWebClientLocation()) {
    return false
  }
  const platform = getRendererAppPlatform()
  return platform === 'darwin' || platform === 'linux' || platform === 'win32'
}
