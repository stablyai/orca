import { appPageOf, type AppPageGeneration } from './app-page-generation'
import type { ActiveGeneration } from '../generations/generation-store'
import { cachedGenerationWall, gateVerdict } from '../host-gates/mobile-web-shell-gates'
import { matchesRoutePattern, routeViewOf } from '../routing/page-route-policy'
import type {
  MobileWebShellFailureCause,
  MobileWebShellGates
} from '../session/mobile-web-shell-session-contract'

/** The build drawing Home, which draws every paired computer's screens too, so they all look and work alike. */
let shown: ActiveGeneration | null = null
// A launch can open a computer's screen first; it waits to learn which page Home chose.
let decided: Promise<unknown> = Promise.resolve()

// Builds that failed on a screen, by its computer or by the app screen's path. It keeps its own page until the app restarts.
const refused = new Set<string>()
const refusalKey = (hostId: string, buildId: string): string => `${hostId}\n${buildId}`

export function decideSharedAppPage(choice: Promise<unknown>): void {
  decided = choice
}

export function setSharedAppPage(page: ActiveGeneration | null): void {
  shown = page
}

export function refuseSharedAppPage(hostId: string, buildId: string): void {
  refused.add(refusalKey(hostId, buildId))
}

/** The page drawing Home, for another of the app's own screens; null when it lacks the screen or failed on it. */
export function appPageShownFor(pathname: string): AppPageGeneration | null {
  return shown === null || refused.has(refusalKey(pathname, shown.buildId))
    ? null
    : appPageOf(shown, pathname)
}

export function refuseAppPageScreen(pathname: string, buildId: string): void {
  refused.add(refusalKey(pathname, buildId))
}

/** Null when this computer's screen is better drawn by the page that computer serves. */
export async function sharedAppPageFor(
  hostId: string,
  /** Read after the wait below, in which the computer's own state can move. */
  read: () => {
    readonly gates: MobileWebShellGates | null
    readonly screen: { readonly pathname: string; readonly wide: boolean } | null
  }
): Promise<ActiveGeneration | null> {
  await decided
  const { gates, screen } = read()
  const page = shown
  if (page === null || refused.has(refusalKey(hostId, page.buildId))) {
    return null
  }
  if (gates !== null) {
    const compat = { ...page.manifest, heldByApp: true }
    if (cachedGenerationWall(gateVerdict(gates, compat), gates, compat) !== null) {
      return null
    }
  }
  const drawn =
    screen === null ||
    routeViewOf(page.manifest.routes, screen.pathname, screen.wide).pageRoutes.some((pattern) =>
      matchesRoutePattern(screen.pathname, pattern)
    )
  return drawn ? page : null
}

/** Failures another build could mend; the rest are the phone's or the connection's. */
export function sharedPageAtFault(reason: MobileWebShellFailureCause): boolean {
  return (
    reason === 'page-fault' ||
    reason === 'document-load-failed' ||
    reason === 'generation-unreadable'
  )
}
