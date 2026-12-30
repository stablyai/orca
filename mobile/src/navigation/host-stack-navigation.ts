import { BRIDGE_MAX_ROUTE_PARAM_CHARS } from '../mobile-web-shell/bridge/protocol/bridge-caps'
import { BRIDGE_OPEN_ROUTE_PARAM } from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { focusedIndex } from '../mobile-web-shell/routing/native-stack-return'
import { hostParamMatches, inPlaceParams, isSameScreen } from './host-stack-route-match'

export type HostStackNavigationState = Readonly<{
  key?: string
  index?: number
  routes: readonly HostStackNavigationRoute[]
}>

export type HostStackNavigationRoute = Readonly<{
  key?: string
  name: string
  params?: Readonly<
    Partial<
      Record<
        'hostId' | 'worktreeId' | 'groupId' | 'executionHost' | typeof BRIDGE_OPEN_ROUTE_PARAM,
        unknown
      >
    >
  >
  state?: HostStackNavigationState
}>

export type HostStackRouteTarget = Readonly<{
  name: string
  params: Readonly<Record<string, string>>
}>

export type HostStackReplaceAction = Readonly<{
  type: 'REPLACE'
  target: string
  source: string
  payload: HostStackRouteTarget
}>

export type HostStackPushAction = Readonly<{
  type: 'PUSH'
  target: string
  payload: HostStackRouteTarget
}>

export type HostStackPopAction = Readonly<{
  type: 'POP'
  target: string
  source: string
  payload: { count: number }
}>

export type HostStackSetParamsAction = Readonly<{
  type: 'SET_PARAMS'
  target: string
  source: string
  payload: { params: Readonly<Record<string, string>> }
}>

export type HostStackRootNavigation = {
  addListener: (event: 'state', listener: () => void) => () => void
  dispatch: (
    action: HostStackReplaceAction | HostStackPushAction | HostStackSetParamsAction
  ) => void
  // Wait for hydration: notification taps can arrive before the root navigator has committed state.
  getState: () => HostStackNavigationState | undefined
}

export type HostStackHostRoute = `/h/${string}`

export type HostStackRouteHref = Readonly<{
  pathname: `/h/${string}`
  params: Readonly<Record<string, string>>
}>

export type HostStackRouter = {
  push: (route: HostStackHostRoute | HostStackRouteHref) => void
  replace: (route: HostStackRouteHref) => void
}

export type HostStackNavigationController = Readonly<{
  cancel: () => void
  isActive: () => boolean
  retarget: (target: HostStackRouteTarget, openInHostDocument: boolean) => void
}>

export type PendingHostStackNavigation = Readonly<{
  hostId: string
  controller: HostStackNavigationController
}>

export const HOST_SESSION_ROUTE = '[hostId]/session/[worktreeId]'
export const HOST_GROUP_ROUTE = '[hostId]/group/[groupId]'
const HOST_INDEX_ROUTE = '[hostId]/index'

// A session opened in its host list's place, so Back returns to what it was opened from, not a list nobody visited.
export const STANDALONE_SESSION_PARAM = 'standalone'
// A bot session opened only to show one of its items (Activity's rows), and that item's page: the page shows at
// once over the session, and its Back leaves the bot too.
export const ITEM_ONLY_PARAM = 'itemOnly'

export function isStandaloneSessionHref(href: string): boolean {
  const [path = '', query = ''] = (href.split('#')[0] ?? '').split('?')
  return (
    /^\/h\/[^/]+\/session\//.test(path) &&
    query.split('&').includes(`${STANDALONE_SESSION_PARAM}=1`)
  )
}

function isSessionRoute(target: HostStackRouteTarget): boolean {
  return target.name === HOST_SESSION_ROUTE
}

// A session or group room opens inside its host's stack; other targets take the host list's place.
function opensInHostStack(target: HostStackRouteTarget): boolean {
  return isSessionRoute(target) || target.name === HOST_GROUP_ROUTE
}

function isStandaloneSession(target: HostStackRouteTarget): boolean {
  return isSessionRoute(target) && target.params[STANDALONE_SESSION_PARAM] === '1'
}

// The host's page is still loading a session that takes its list's place, so nobody has seen that list.
function awaitsStandaloneSession(route: HostStackNavigationRoute | undefined): boolean {
  const open = route?.params?.[BRIDGE_OPEN_ROUTE_PARAM]
  if (route?.name !== HOST_INDEX_ROUTE || typeof open !== 'string') {
    return false
  }
  try {
    return isStandaloneSessionHref(open.startsWith('/') ? open : decodeURIComponent(open))
  } catch {
    return false
  }
}

// Back returns to the opener: over this host's own screen a session stacks, from anywhere else it takes the list's place.
function overItsOpener(
  navigation: HostStackRootNavigation,
  hostId: string,
  target: HostStackRouteTarget
): HostStackRouteTarget {
  if (!isSessionRoute(target)) {
    return target
  }
  const { [STANDALONE_SESSION_PARAM]: _standalone, ...params } = target.params
  const state = navigation.getState()
  const hostState = state && focusedHostRoute(state)?.state
  const focused = hostState && focusedRouteOf(hostState)
  const overHost =
    hostParamMatches(focused?.params?.hostId, hostId) && !awaitsStandaloneSession(focused)
  return {
    ...target,
    params: overHost ? params : { ...params, [STANDALONE_SESSION_PARAM]: '1' }
  }
}

const SETTLED_NAVIGATION: HostStackNavigationController = {
  cancel: () => {},
  isActive: () => false,
  retarget: () => {}
}

export function hostStackHostRoute(hostId: string): HostStackHostRoute {
  return `/h/${encodeURIComponent(hostId)}`
}

export function hostStackRouteHref(target: HostStackRouteTarget): HostStackRouteHref {
  return { pathname: `/h/${target.name}`, params: target.params }
}

// The host screen hands this to its page (`open`), which resolves it through Expo's linking as an in-page tap would; null when it can't fit the param.
function sessionOpenHref(target: HostStackRouteTarget): string | null {
  const { hostId = '', worktreeId = '', ...query } = target.params
  const search = Object.entries(query)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&')
  const href = `/h/${encodeURIComponent(hostId)}/session/${encodeURIComponent(worktreeId)}${search === '' ? '' : `?${search}`}`
  return href.length <= BRIDGE_MAX_ROUTE_PARAM_CHARS ? href : null
}

function focusedRouteOf(state: HostStackNavigationState): HostStackNavigationRoute | undefined {
  return state.routes[focusedIndex(state)]
}

// Find the focused h route through Expo’s internal root navigator as well as callers already inside the root stack.
function focusedHostRoute(state: HostStackNavigationState): HostStackNavigationRoute | null {
  let current: HostStackNavigationState | undefined = state
  while (current) {
    const route = focusedRouteOf(current)
    if (!route) {
      return null
    }
    if (route.name === 'h') {
      return route
    }
    current = route.state
  }
  return null
}

function mountedHostStack(
  hostContainer: HostStackNavigationRoute,
  expectedHostId: string
): { key: string; routeKey: string } | null {
  const hostState = hostContainer.state
  const hostRoute = hostState && focusedRouteOf(hostState)
  if (
    !hostState?.key ||
    hostRoute?.name !== HOST_INDEX_ROUTE ||
    !hostRoute.key ||
    !hostParamMatches(hostRoute.params?.hostId, expectedHostId)
  ) {
    return null
  }
  return { key: hostState.key, routeKey: hostRoute.key }
}

// A group room or a screen that takes the host list's place opens in one push (mounting the list first flashed it); a session opens in its host's document.
export function navigateToHostStackRoute(
  navigation: HostStackRootNavigation,
  router: HostStackRouter,
  hostId: string,
  target: HostStackRouteTarget,
  openInHostDocument = false
): HostStackNavigationController {
  const state = navigation.getState()
  const hostState = state && focusedHostRoute(state)?.state
  const focused = hostState && focusedRouteOf(hostState)
  if (
    hostState?.key &&
    focused?.key &&
    focused.name === target.name &&
    hostParamMatches(focused.params?.hostId, hostId) &&
    isSameScreen(focused, target)
  ) {
    navigation.dispatch({
      type: 'SET_PARAMS',
      target: hostState.key,
      source: focused.key,
      payload: {
        params: opensInHostStack(target) ? inPlaceParams(focused, target) : target.params
      }
    })
    return SETTLED_NAVIGATION
  }
  // The host screen opens the session inside its document when the page it activates can, else pushes it as before.
  const href = openInHostDocument && isSessionRoute(target) ? sessionOpenHref(target) : null
  // useLocalSearchParams decodes every value once more, which would undo the target's own escapes.
  const open = href === null ? null : encodeURIComponent(href)
  const inThisHost = hostState?.key && hostParamMatches(focused?.params?.hostId, hostId)
  if (open !== null && inThisHost && focused?.key && focused.name === HOST_INDEX_ROUTE) {
    navigation.dispatch({
      type: 'SET_PARAMS',
      target: hostState.key,
      source: focused.key,
      payload: { params: { [BRIDGE_OPEN_ROUTE_PARAM]: open } }
    })
    return SETTLED_NAVIGATION
  }
  // Already inside this host: pushing the host route again would stack a second list.
  if (opensInHostStack(target) && inThisHost) {
    if (isStandaloneSession(target) && focused?.key && focused.name === HOST_INDEX_ROUTE) {
      navigation.dispatch({
        type: 'REPLACE',
        target: hostState.key,
        source: focused.key,
        payload: target
      })
    } else {
      navigation.dispatch({ type: 'PUSH', target: hostState.key, payload: target })
    }
    return SETTLED_NAVIGATION
  }
  // Activity has no host list to return to. Start its document on the session itself.
  const itemOnly = target.params[ITEM_ONLY_PARAM] === '1' && isStandaloneSession(target)
  if (!isSessionRoute(target) || itemOnly) {
    router.push(hostStackRouteHref(target))
    return SETTLED_NAVIGATION
  }
  const hostHref =
    open === null
      ? hostStackHostRoute(hostId)
      : { pathname: '/h/[hostId]' as const, params: { hostId, [BRIDGE_OPEN_ROUTE_PARAM]: open } }
  return openWhenHostStackCommits(
    navigation,
    router,
    hostId,
    () => router.push(hostHref),
    open === null ? [target, openInHostDocument] : null
  )
}

// Push the host, then open the latest target on its stack once it commits; another tap for this host retargets instead of pushing a second document.
function openWhenHostStackCommits(
  navigation: HostStackRootNavigation,
  router: HostStackRouter,
  hostId: string,
  pushHost: () => void,
  first: [HostStackRouteTarget, boolean] | null = null
): HostStackNavigationController {
  let active = true
  let hostRouteSeen = false
  let latest = first
  let unsubscribe = () => {}
  const dispose = () => {
    if (active) {
      active = false
      unsubscribe()
    }
  }
  const onState = () => {
    const state = active ? navigation.getState() : undefined
    if (!state) {
      return
    }
    const hostContainer = focusedHostRoute(state)
    if (!hostContainer) {
      if (hostRouteSeen) {
        dispose()
      }
      return
    }
    hostRouteSeen = true
    const hostStack = mountedHostStack(hostContainer, hostId)
    if (!hostStack) {
      // Root state that omits the mounted child stack: let Expo Router resolve the target instead.
      if (hostParamMatches(hostContainer.params?.hostId, hostId)) {
        dispose()
        if (latest) {
          const href = hostStackRouteHref(latest[0])
          const overList = isSessionRoute(latest[0]) && !isStandaloneSession(latest[0])
          return void (overList ? router.push(href) : router.replace(href))
        }
      }
      return
    }
    dispose()
    if (latest && isSessionRoute(latest[0])) {
      navigateToHostStackRoute(navigation, router, hostId, ...latest)
    } else if (latest) {
      navigation.dispatch({
        type: 'REPLACE',
        target: hostStack.key,
        source: hostStack.routeKey,
        payload: latest[0]
      })
    }
  }

  try {
    unsubscribe = navigation.addListener('state', onState)
    pushHost()
  } catch (error) {
    dispose()
    throw error
  }
  return {
    cancel: dispose,
    isActive: () => active,
    retarget: (target, openInHostDocument) => {
      if (active) {
        latest = [target, openInHostDocument]
      }
    }
  }
}

export function coordinateHostStackNavigation(
  current: PendingHostStackNavigation | null,
  navigation: HostStackRootNavigation,
  router: HostStackRouter,
  hostId: string,
  requested: HostStackRouteTarget,
  openInHostDocument = false,
  // A relaunch reopens a session over the list it was left on.
  keepPlacement = false
): PendingHostStackNavigation {
  const target = keepPlacement ? requested : overItsOpener(navigation, hostId, requested)
  if (current?.hostId === hostId && current.controller.isActive()) {
    current.controller.retarget(target, openInHostDocument)
    return current
  }
  current?.controller.cancel()
  return {
    hostId,
    controller: navigateToHostStackRoute(navigation, router, hostId, target, openInHostDocument)
  }
}
