import { useEffect } from 'react'
import {
  settleHeldPageCrashes,
  recordPageCrash
} from '../../diagnostics/crash/mobile-crash-capture'
import type { BridgeErrorCapture } from '../bridge/protocol/bridge-error-capture'
import type { PageFaultStacks } from '../bridge/protocol/bridge-page-fault-stacks'
import { pageFaultLine } from './shell-lifecycle-log'
import { recordShellLifecycleLine } from './shell-lifecycle-line-recorder'
import { matchesRoutePattern } from '../routing/page-route-policy'
import type { MobileWebShellSessionState } from '../session/mobile-web-shell-session-contract'

/** Logs a page fault and saves it as a crash report naming the page build and the desktop that served it. */
export function recordShellPageFault(
  hostId: string,
  error: BridgeErrorCapture,
  stacks: PageFaultStacks,
  state: MobileWebShellSessionState,
  routePatterns: readonly string[],
  pathname: string
): void {
  console.warn('[web-shell] the page faulted', error)
  recordShellLifecycleLine(hostId, pageFaultLine(error, stacks.contained))
  recordPageCrash(error, stacks, {
    // The manifest's pattern names the screen without its ids.
    route: routePatterns.find((pattern) => matchesRoutePattern(pathname, pattern)) ?? 'unlisted',
    ...(state.kind === 'ready'
      ? { pageBuildId: state.buildId, desktopVersion: state.compat.desktopVersion }
      : {})
  })
}

/** A fault the silent reload recovers from is saved and nothing more; one that ends on the failure screen is asked about. */
export function useOfferPageCrashOnFailure(state: MobileWebShellSessionState): void {
  // Other failures (a download, a dead renderer) have no fault report of their own to offer.
  const pageFailed = state.kind === 'failed' && state.reason === 'page-fault'
  useEffect(() => {
    if (pageFailed) {
      settleHeldPageCrashes(true)
    }
  }, [pageFailed])
}
