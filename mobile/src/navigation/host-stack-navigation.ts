import { BRIDGE_OPEN_ROUTE_PARAM } from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { focusedIndex } from '../mobile-web-shell/routing/native-stack-return'
import { SESSION_PANE_INTENT_PARAM } from '../session/session-pane-intent'
import { openWhenHostStackCommits } from './host-stack-deferred-mount'
import { hostParamMatches, isSameScreen } from './host-stack-route-match'
import {
  createHostStackTargetAckWaiter,
  HOST_SESSION_ROUTE,
  isHostStackRequestExpired,
  requiresHostStackTargetAcknowledgement,
  sessionOpenHref
} from './host-stack-target-acknowledgement'
import type {
  HostStackHostRoute,
  HostStackNavigationController,
  HostStackNavigationOptions,
  HostStackNavigationRoute,
  HostStackNavigationState,
  HostStackRootNavigation,
  HostStackRouteHref,
  HostStackRouter,
  HostStackRouteTarget,
  PendingHostStackNavigation
} from './host-stack-navigation-types'

export type * from './host-stack-navigation-types'
export { HOST_SESSION_ROUTE }

export const HOST_GROUP_ROUTE = '[hostId]/group/[groupId]'
const HOST_INDEX_ROUTE = '[hostId]/index'

// A session opened in its host list's place (Home's agent and bot rows), so Back leaves the host instead of showing the list.
export const STANDALONE_SESSION_PARAM = 'standalone'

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

// A session or group room keeps its host's list beneath it so Back lands there, unless the session is standalone.
function opensOverHostList(target: HostStackRouteTarget): boolean {
  return opensInHostStack(target) && target.params[STANDALONE_SESSION_PARAM] !== '1'
}

const SETTLED_NAVIGATION: HostStackNavigationController = {
  cancel: () => {},
  isActive: () => false,
  retarget: () => Promise.resolve(false),
  outcome: Promise.resolve(true)
}

const CANCELLED_NAVIGATION: HostStackNavigationController = {
  cancel: () => {},
  isActive: () => false,
  retarget: () => Promise.resolve(false),
  outcome: Promise.resolve(false)
}

export function hostStackHostRoute(hostId: string): HostStackHostRoute {
  return `/h/${encodeURIComponent(hostId)}`
}

export function hostStackRouteHref(target: HostStackRouteTarget): HostStackRouteHref {
  return { pathname: `/h/${target.name}`, params: target.params }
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

function finishImmediateDispatch(
  hostId: string,
  target: HostStackRouteTarget,
  openHref: string | null,
  options?: HostStackNavigationOptions,
  onCancel?: () => void
): HostStackNavigationController {
  if (!requiresHostStackTargetAcknowledgement(target)) {
    return SETTLED_NAVIGATION
  }
  const waiter = createHostStackTargetAckWaiter({ hostId, target, openHref, options, onCancel })
  return {
    cancel: waiter.cancel,
    isActive: () => false,
    retarget: () => Promise.resolve(false),
    outcome: waiter.outcome
  }
}

const DEFERRED_MOUNT_DEPS = {
  hostIndexRoute: HOST_INDEX_ROUTE,
  opensInHostStack,
  opensOverHostList,
  hostStackRouteHref,
  focusedHostRoute,
  navigateNow: navigateToHostStackRoute
} as const

// Mount the host first, then open the target after its stack commits; a cold nested push otherwise resolves to a blank index without hostId.
export function navigateToHostStackRoute(
  navigation: HostStackRootNavigation,
  router: HostStackRouter,
  hostId: string,
  target: HostStackRouteTarget,
  openInHostDocument = false,
  options?: HostStackNavigationOptions
): HostStackNavigationController {
  if (isHostStackRequestExpired(options)) {
    return CANCELLED_NAVIGATION
  }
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
      // A pane request names its whole item intent: without an item it ends an earlier one.
      payload: {
        params:
          isSessionRoute(target) && target.params.paneKey
            ? { botItem: '', ...target.params }
            : target.params
      }
    })
    const hostStackKey = hostState.key
    const focusedRouteKey = focused.key
    const clearExpiredPaneKey =
      isSessionRoute(target) && target.params.paneKey
        ? () => {
            const latestState = navigation.getState()
            const latestHostState = latestState && focusedHostRoute(latestState)?.state
            const latestRoute = latestHostState?.routes.find(
              (route) => route.key === focusedRouteKey
            )
            if (
              latestHostState?.key === hostStackKey &&
              latestRoute?.params?.paneKey === target.params.paneKey &&
              (latestRoute.params?.[SESSION_PANE_INTENT_PARAM] ?? null) ===
                (target.params[SESSION_PANE_INTENT_PARAM] ?? null)
            ) {
              navigation.dispatch({
                type: 'SET_PARAMS',
                target: hostStackKey,
                source: focusedRouteKey,
                payload: { params: { paneKey: '' } }
              })
            }
          }
        : undefined
    return finishImmediateDispatch(hostId, target, null, options, clearExpiredPaneKey)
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
    return finishImmediateDispatch(hostId, target, href, options)
  }
  // Already inside this host: pushing the host route again would stack a second list.
  if (opensInHostStack(target) && inThisHost) {
    if (!opensOverHostList(target) && focused?.key && focused.name === HOST_INDEX_ROUTE) {
      navigation.dispatch({
        type: 'REPLACE',
        target: hostState.key,
        source: focused.key,
        payload: target
      })
    } else {
      navigation.dispatch({ type: 'PUSH', target: hostState.key, payload: target })
    }
    return finishImmediateDispatch(hostId, target, null, options)
  }
  return open === null
    ? openWhenHostStackCommits(
        navigation,
        router,
        hostId,
        () => router.push(hostStackHostRoute(hostId)),
        { target, openInHostDocument, pushedOpenHref: null, options },
        DEFERRED_MOUNT_DEPS
      )
    : openWhenHostStackCommits(
        navigation,
        router,
        hostId,
        () =>
          router.push({
            pathname: '/h/[hostId]',
            params: { hostId, [BRIDGE_OPEN_ROUTE_PARAM]: open }
          }),
        { target, openInHostDocument, pushedOpenHref: href, options },
        DEFERRED_MOUNT_DEPS
      )
}

export function coordinateHostStackNavigation(
  current: PendingHostStackNavigation | null,
  navigation: HostStackRootNavigation,
  router: HostStackRouter,
  hostId: string,
  target: HostStackRouteTarget,
  openInHostDocument = false,
  options?: HostStackNavigationOptions
): PendingHostStackNavigation {
  if (current?.hostId === hostId && current.controller.isActive()) {
    const outcome = current.controller.retarget(target, openInHostDocument, options)
    return { hostId, controller: current.controller, outcome }
  }
  current?.controller.cancel()
  const controller = navigateToHostStackRoute(
    navigation,
    router,
    hostId,
    target,
    openInHostDocument,
    options
  )
  return { hostId, controller, outcome: controller.outcome }
}
