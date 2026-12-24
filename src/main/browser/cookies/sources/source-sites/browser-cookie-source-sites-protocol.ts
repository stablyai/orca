import type { DetectedBrowser } from '../browser-cookie-source-profiles'
import type { BrowserCookieSourceSitesResult } from '../../../../../shared/browser/cookies/browser-cookie-source-sites'
import type { StagedCookieReplay } from '../../staging/browser-session-cookie-replay'

export type CookieSourceSitesWorkerRequest =
  | { id: number; kind: 'firefox'; requireCookies: boolean }
  | { id: number; kind: 'list'; browserFamily: string; browserProfile?: string }
  | { id: number; kind: 'replay'; replay: StagedCookieReplay }

export type CookieSourceSitesWorkerResponse =
  | { id: number; kind: 'firefox'; browser: DetectedBrowser | null }
  | { id: number; kind: 'list'; result: BrowserCookieSourceSitesResult }
  | { id: number; kind: 'replay'; completed: string[] }
