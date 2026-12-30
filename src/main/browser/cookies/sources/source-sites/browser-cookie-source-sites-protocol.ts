import type { DetectedBrowser } from '../browser-cookie-source-profiles'
import type { FirefoxScan } from '../browser-cookie-detection'
import type { BrowserCookieSourceSitesResult } from '../../../../../shared/browser/cookies/browser-cookie-source-sites'
import type { StagedCookieReplay } from '../../staging/browser-session-cookie-replay'

export type CookieSiteSource = Pick<DetectedBrowser, 'family' | 'cookiesPath'>

export type CookieSourceSitesWorkerRequest =
  | ({ id: number; kind: 'site-count' } & CookieSiteSource)
  | { id: number; kind: 'profile-count'; directory: string }
  | { id: number; kind: 'firefox'; directory?: string }
  | { id: number; kind: 'list'; browserFamily: string; browserProfile?: string }
  | { id: number; kind: 'replay'; replay: StagedCookieReplay }

export type CookieSourceSitesWorkerResponse =
  | { id: number; kind: 'site-count' | 'profile-count'; count: number | undefined }
  | { id: number; kind: 'firefox'; result: FirefoxScan }
  | { id: number; kind: 'list'; result: BrowserCookieSourceSitesResult }
  | { id: number; kind: 'replay'; completed: string[] }
