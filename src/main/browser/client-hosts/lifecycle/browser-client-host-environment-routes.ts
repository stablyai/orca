import {
  registerBrowserClientDownloadRouter,
  type BrowserClientDownloadRouter
} from '../file-transfers/browser-client-download-routing'
import { registerBrowserClientPageCookieJars } from '../../client-pages/lifecycle/browser-client-page-cookie-jars'
import type { BrowserClientPageCookieJar } from '../../client-pages/lifecycle/browser-client-page-retained-state'

/** Scope routes by environment so downloads and cookie imports reach the owning runtime. */
export function registerBrowserClientHostEnvironmentRoutes(
  environmentId: string,
  downloadRouter: BrowserClientDownloadRouter,
  pageCookieJar: (browserPageId: string) => BrowserClientPageCookieJar | null
): { release(): void } {
  const releases = [
    registerBrowserClientDownloadRouter(environmentId, downloadRouter),
    registerBrowserClientPageCookieJars(environmentId, pageCookieJar)
  ]
  return {
    release: () => {
      for (const release of releases) {
        release()
      }
    }
  }
}
