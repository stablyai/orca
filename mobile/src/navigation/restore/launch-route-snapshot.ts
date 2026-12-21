import { readTrail, trailHrefHostId, trailHrefOf } from './route-trail'

export const LAUNCH_ROUTE_SNAPSHOT_KEY = 'orca:launch-route:v1'

// Two launches in a row that never settled: the restored screen is what closes the app.
const MAX_UNSETTLED_ATTEMPTS = 2

/** The screens open above Home when the app was last used, and the stack inside each one's page. */
export type LaunchRouteSnapshot = Readonly<{
  stack: readonly string[]
  trails: Readonly<Record<string, readonly string[]>>
  attempts: number
}>

type NavigationRoute = Readonly<{
  name: string
  params?: object
  state?: Readonly<{ routes: readonly NavigationRoute[] }>
}>

export type RootNavigationState = Readonly<{ routes: readonly NavigationRoute[] }>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

// Before a nested stack first changes, React Navigation holds its one screen as the parent's params.
function hostStackRoutes(route: NavigationRoute): readonly NavigationRoute[] {
  if (route.state) {
    return route.state.routes
  }
  const params: unknown = route.params
  if (!isRecord(params) || typeof params.screen !== 'string') {
    return []
  }
  return [{ name: params.screen, params: isRecord(params.params) ? params.params : {} }]
}

/** The host screens on the native stack, bottom first; null when one cannot be reopened by its href. */
export function launchStackOf(state: RootNavigationState | undefined): readonly string[] | null {
  const hrefs: string[] = []
  // Expo Router wraps the app's stack in its own root navigator.
  const routes = (state?.routes ?? []).flatMap((route) =>
    route.name.startsWith('__') ? (route.state?.routes ?? []) : [route]
  )
  for (const route of routes) {
    // Settings and pairing screens are not a place to return to; what is beneath them is.
    if (route.name !== 'h') {
      continue
    }
    for (const screen of hostStackRoutes(route)) {
      const href = trailHrefOf(screen)
      if (href === null) {
        return null
      }
      hrefs.push(href)
    }
  }
  return readTrail(hrefs) ?? (hrefs.length === 0 ? [] : null)
}

export function readLaunchRouteSnapshot(raw: string | null): LaunchRouteSnapshot | null {
  if (!raw) {
    return null
  }
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRecord(value)) {
    return null
  }
  const { stack, trails, attempts } = value
  const readStack = readTrail(stack)
  if (readStack === null || typeof trails !== 'object' || trails === null) {
    return null
  }
  const readTrails: Record<string, readonly string[]> = {}
  for (const [key, trail] of Object.entries(trails)) {
    const read = readTrail(trail)
    if (read !== null) {
      readTrails[key] = read
    }
  }
  return {
    stack: readStack,
    trails: readTrails,
    attempts:
      typeof attempts === 'number' && Number.isInteger(attempts) && attempts > 0 ? attempts : 0
  }
}

/**
 * What a launch reopens: nothing when a notification or link names its own screen, when a host on
 * the stack is no longer paired, or when the last launches closed before their screen settled.
 */
export function launchRestoreOf(args: {
  snapshot: LaunchRouteSnapshot | null
  explicitLaunch: boolean
  knownHostIds: ReadonlySet<string>
}): LaunchRouteSnapshot | null {
  const { snapshot } = args
  if (snapshot === null || args.explicitLaunch || snapshot.attempts >= MAX_UNSETTLED_ATTEMPTS) {
    return null
  }
  const hrefs = [...snapshot.stack, ...Object.values(snapshot.trails).flat()]
  return hrefs.every((href) => args.knownHostIds.has(trailHrefHostId(href) ?? '')) ? snapshot : null
}
