import type { BrowserCookieSourceSitesResult } from '../../../../../shared/browser/cookies/browser-cookie-source-sites'
import type { StagedCookieReplay } from '../../staging/browser-session-cookie-replay'

export type CookieSourceSitesWorkerRequest =
  | { id: number; kind: 'list'; browserFamily: string; browserProfile?: string }
  | { id: number; kind: 'replay'; replay: StagedCookieReplay }

export type CookieSourceSitesWorkerResponse =
  | { id: number; kind: 'list'; result: BrowserCookieSourceSitesResult }
  | { id: number; kind: 'replay'; completed: string[] }
