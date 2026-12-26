import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { isLazyChunkLoadError } from '@/app-shell/startup/lazy-with-retry'
import { waitForWebServer } from '@/app-shell/startup/wait-for-web-server'

/** React keeps a failed load, and a newer server no longer has the file, so Orca Web retries with a new page. */
export function reloadWebPageForFailedPart(error: Error | null): boolean {
  if (!isWebClientLocation() || !isLazyChunkLoadError(error)) {
    return false
  }
  void waitForWebServer().then(() => window.location.reload())
  return true
}
