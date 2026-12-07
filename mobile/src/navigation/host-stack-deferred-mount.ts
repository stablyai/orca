import { focusedIndex } from '../mobile-web-shell/routing/native-stack-return'
import { hostParamMatches } from './host-stack-route-match'
import {
  armHostStackRequestExpiry,
  createHostStackTargetAckWaiter,
  isHostStackRequestExpired,
  markHostStackOpenCancelled,
  requiresHostStackTargetAcknowledgement
} from './host-stack-target-acknowledgement'
import type {
  HostStackNavigationController,
  HostStackNavigationOptions,
  HostStackNavigationRoute,
  HostStackNavigationState,
  HostStackRootNavigation,
  HostStackRouteHref,
  HostStackRouter,
  HostStackRouteTarget
} from './host-stack-navigation-types'

export type PendingMountRequestSpec = Readonly<{
  target: HostStackRouteTarget
  openInHostDocument: boolean
  pushedOpenHref: string | null
  options?: HostStackNavigationOptions
}>

type PendingMountRequest = PendingMountRequestSpec & {
  token: number
  outcome: Promise<boolean>
  resolve: (applied: boolean) => void
  cleanupExpiry: () => void
}

type DeferredMountDeps = Readonly<{
  hostIndexRoute: string
  opensInHostStack: (target: HostStackRouteTarget) => boolean
  opensOverHostList: (target: HostStackRouteTarget) => boolean
  hostStackRouteHref: (target: HostStackRouteTarget) => HostStackRouteHref
  focusedHostRoute: (state: HostStackNavigationState) => HostStackNavigationRoute | null
  navigateNow: (
    navigation: HostStackRootNavigation,
    router: HostStackRouter,
    hostId: string,
    target: HostStackRouteTarget,
    openInHostDocument: boolean,
    options?: HostStackNavigationOptions
  ) => HostStackNavigationController
}>

function mountedHostStack(
  hostContainer: HostStackNavigationRoute,
  expectedHostId: string,
  hostIndexRoute: string
): { key: string; routeKey: string } | null {
  const hostState = hostContainer.state
  const hostRoute = hostState?.routes[focusedIndex(hostState)]
  if (
    !hostState?.key ||
    hostRoute?.name !== hostIndexRoute ||
    !hostRoute.key ||
    !hostParamMatches(hostRoute.params?.hostId, expectedHostId)
  ) {
    return null
  }
  return { key: hostState.key, routeKey: hostRoute.key }
}

// Push the host, then open the latest target on its stack once it commits; another tap for this host retargets instead of pushing a second document.
export function openWhenHostStackCommits(
  navigation: HostStackRootNavigation,
  router: HostStackRouter,
  hostId: string,
  pushHost: () => void,
  initial: PendingMountRequestSpec,
  deps: DeferredMountDeps
): HostStackNavigationController {
  let active = true
  let hostRouteSeen = false
  let token = 0
  let unsubscribe = () => {}
  let cancelPendingAck = () => {}

  const deactivate = () => {
    if (!active) {
      return false
    }
    active = false
    unsubscribe()
    return true
  }

  const settleRequest = (req: PendingMountRequest, applied: boolean, markCancelled: boolean) => {
    req.cleanupExpiry()
    if (!applied && markCancelled && req.pushedOpenHref !== null) {
      markHostStackOpenCancelled(hostId, req.pushedOpenHref)
    }
    req.resolve(applied)
  }

  const finish = (applied: boolean) => {
    if (deactivate()) {
      settleRequest(current, applied, !applied)
    }
  }

  let current!: PendingMountRequest

  const activateRequest = (spec: PendingMountRequestSpec): PendingMountRequest => {
    const myToken = ++token
    let settled = false
    let resolveRaw = (_applied: boolean): void => {}
    const outcome = new Promise<boolean>((resolve) => {
      resolveRaw = resolve
    })
    const req: PendingMountRequest = {
      ...spec,
      token: myToken,
      outcome,
      resolve: (applied) => {
        if (!settled) {
          settled = true
          resolveRaw(applied)
        }
      },
      cleanupExpiry: () => {}
    }
    // Assign before arming expiry so synchronous expiry on an already-passed deadline cannot hit TDZ or stale token.
    current = req
    req.cleanupExpiry = armHostStackRequestExpiry(spec.options, () => {
      if (active && current.token === myToken) {
        finish(false)
      }
    })
    return req
  }

  activateRequest(initial)

  const settleWithTargetAck = (req: PendingMountRequest, openHref: string | null) => {
    if (!requiresHostStackTargetAcknowledgement(req.target)) {
      req.resolve(true)
      return
    }
    const waiter = createHostStackTargetAckWaiter({
      hostId,
      target: req.target,
      openHref,
      options: req.options
    })
    cancelPendingAck = waiter.cancel
    void waiter.outcome.then(req.resolve, () => req.resolve(false))
  }

  const onState = () => {
    const state = active ? navigation.getState() : undefined
    if (!state) {
      return
    }
    if (isHostStackRequestExpired(current.options)) {
      finish(false)
      return
    }
    const hostContainer = deps.focusedHostRoute(state)
    if (!hostContainer) {
      if (hostRouteSeen) {
        finish(false)
      }
      return
    }
    hostRouteSeen = true
    const hostStack = mountedHostStack(hostContainer, hostId, deps.hostIndexRoute)
    if (!hostStack) {
      // Root state that omits the mounted child stack: let Expo Router resolve the target instead.
      if (hostParamMatches(hostContainer.params?.hostId, hostId)) {
        const req = current
        deactivate()
        req.cleanupExpiry()
        try {
          if (req.pushedOpenHref === null) {
            const href = deps.hostStackRouteHref(req.target)
            if (deps.opensOverHostList(req.target)) {
              router.push(href)
            } else {
              router.replace(href)
            }
          }
          settleWithTargetAck(req, req.pushedOpenHref)
        } catch (error) {
          req.resolve(false)
          throw error
        }
      }
      return
    }
    const req = current
    deactivate()
    req.cleanupExpiry()
    try {
      if (req.pushedOpenHref !== null) {
        settleWithTargetAck(req, req.pushedOpenHref)
        return
      }
      if (deps.opensInHostStack(req.target)) {
        const delegated = deps.navigateNow(
          navigation,
          router,
          hostId,
          req.target,
          req.openInHostDocument,
          req.options
        )
        cancelPendingAck = delegated.cancel
        void delegated.outcome.then(req.resolve, () => req.resolve(false))
        return
      }
      navigation.dispatch({
        type: 'REPLACE',
        target: hostStack.key,
        source: hostStack.routeKey,
        payload: req.target
      })
      req.resolve(true)
    } catch (error) {
      req.resolve(false)
      throw error
    }
  }

  if (!active) {
    return {
      cancel: () => {},
      isActive: () => false,
      retarget: () => Promise.resolve(false),
      outcome: current.outcome
    }
  }

  try {
    unsubscribe = navigation.addListener('state', onState)
    pushHost()
  } catch (error) {
    finish(false)
    throw error
  }
  return {
    cancel: () => {
      finish(false)
      cancelPendingAck()
    },
    isActive: () => active,
    retarget: (target, openInHostDocument, options) => {
      if (!active) {
        return Promise.resolve(false)
      }
      settleRequest(current, false, true)
      if (isHostStackRequestExpired(options)) {
        deactivate()
        return Promise.resolve(false)
      }
      return activateRequest({ target, openInHostDocument, pushedOpenHref: null, options }).outcome
    },
    get outcome() {
      return current.outcome
    }
  }
}
