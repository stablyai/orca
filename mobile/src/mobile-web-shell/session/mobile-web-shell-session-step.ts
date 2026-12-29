import { CHECKING } from '../host-gates/mobile-web-shell-gates'
import type {
  MobileWebShellSession,
  MobileWebShellSessionEffect,
  MobileWebShellStep
} from './mobile-web-shell-session-contract'

export const CLEAR_RETRY_FLAGS = {
  manifestFirst: false,
  redownloadBuildId: null,
  retryingSameBuildId: null,
  sameBuildReopened: false
} as const

export function step(
  session: MobileWebShellSession,
  patch: Partial<MobileWebShellSession>,
  effects: readonly MobileWebShellSessionEffect[] = []
): MobileWebShellStep {
  return { session: { ...session, ...patch }, effects }
}

export function createMobileWebShellSession(
  routePathname: string,
  wide = false,
  appNamesRoute = true
): MobileWebShellSession {
  return {
    routePathname,
    appNamesRoute,
    wide,
    pageRoutes: [],
    pageRouteGrants: [],
    routeGrants: [],
    routes: undefined,
    ownsHostArea: false,
    state: CHECKING,
    retriedOnce: false,
    remountedOnce: false,
    reclaimedOnce: false,
    pageRemountedOnce: false,
    pageReady: false,
    pagePainted: false,
    documentLoaded: false,
    pageBackClaimed: false,
    gates: null,
    cached: null,
    updateNotice: null,
    requestedBuildId: null,
    requestedCompat: null,
    verdicted: false,
    pageFaultBuildId: null,
    verifiedDownloadBuildId: null,
    repairedGenerationBuildId: null,
    confirmedHostBuildId: null,
    unsupportedBuildId: null,
    ...CLEAR_RETRY_FLAGS,
    flow: 0
  }
}
