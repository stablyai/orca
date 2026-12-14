import type { BrowserCookieSourceSitesResult } from '../../../../../shared/browser/cookies/browser-cookie-source-sites'

export type CookieSourceSitesWorkerRequest = {
  id: number
  browserFamily: string
  browserProfile?: string
}

export type CookieSourceSitesWorkerResponse = { id: number; result: BrowserCookieSourceSitesResult }
