import { useEffect, useEffectEvent, useMemo, useState } from 'react'
import {
  acknowledgeHostStackTargetFromRouteParamClear,
  failHostStackTargetForRoute,
  isHostStackOpenCancelled
} from '../../navigation/host-stack-target-acknowledgement'
import { MOBILE_WEB_PAGE_VERSION_OPENS_TARGETS } from '../../transport/web-bundle/mobile-web-bundle-compat'
import { BRIDGE_MAX_ROUTE_PARAM_CHARS } from '../bridge/protocol/bridge-caps'
import type { BridgeInitRoute } from '../bridge/protocol/bridge-init-route'
import {
  BRIDGE_OPEN_ROUTE_PARAM,
  type BridgeClearableRouteParam
} from '../bridge/page-lifecycle/bridge-route-update'
import type { MobileWebShellSessionState } from '../session/mobile-web-shell-session-contract'

type PageLocation = Readonly<{ sessionId: string; href: string }>

function isUnavailableShellState(state: MobileWebShellSessionState): boolean {
  return (
    state.kind === 'failed' ||
    state.kind === 'offline' ||
    state.kind === 'wall' ||
    state.kind === 'route-unavailable'
  )
}

// What `open` the shown page gets. It waits for the build the shell activates: a page older than `open` gets the target pushed natively,
// as it would hand back a route it doesn't serve. A document that replaces a lost one (renderer loss, retry) reopens where its page last was.
export function usePageOpenTarget(args: {
  hostId: string
  route: BridgeInitRoute
  session: MobileWebShellSessionState
  isFocused: () => boolean
  openNatively: (href: string) => void
  onRouteParamClear?: (param: BridgeClearableRouteParam, value: string) => void
}): {
  pageRoute: BridgeInitRoute
  recordLocation: (href: string) => void
  onRouteParamClear: (param: BridgeClearableRouteParam, value: string) => void
  onBridgeRouteParamClear: (param: BridgeClearableRouteParam, value: string) => void
  onRouteRefusedClear: (param: BridgeClearableRouteParam, value: string) => void
} {
  const { hostId, route, session } = args
  const sessionId = session.kind === 'ready' ? session.sessionId : null
  const pageVersion = session.kind === 'ready' ? (session.compat.pageVersion ?? 0) : null
  const [located, setLocated] = useState<PageLocation | null>(null)
  const [restore, setRestore] = useState<string | null>(null)
  if (sessionId !== null && located !== null && located.sessionId !== sessionId) {
    setLocated({ sessionId, href: located.href })
    // Only a place inside this screen, like a session its host list opened, that fits the param.
    const restorable =
      located.href.startsWith(`${route.pathname}/`) &&
      located.href.length <= BRIDGE_MAX_ROUTE_PARAM_CHARS
    setRestore(restorable ? located.href : null)
  }
  const rawRequested = route.params?.[BRIDGE_OPEN_ROUTE_PARAM]
  const cancelledRequested =
    rawRequested !== undefined && isHostStackOpenCancelled(hostId, rawRequested)
  const requested = cancelledRequested ? undefined : rawRequested
  const opensTargets = pageVersion !== null && pageVersion >= MOBILE_WEB_PAGE_VERSION_OPENS_TARGETS
  const goesNative = requested !== undefined && pageVersion !== null && !opensTargets
  const open = goesNative
    ? undefined
    : (requested ?? (opensTargets ? (restore ?? undefined) : undefined))

  const pageRoute = useMemo(() => {
    if (open === rawRequested) {
      return route
    }
    const { [BRIDGE_OPEN_ROUTE_PARAM]: _requested, ...params } = route.params ?? {}
    return {
      ...route,
      params: open === undefined ? params : { ...params, [BRIDGE_OPEN_ROUTE_PARAM]: open }
    }
  }, [open, rawRequested, route])

  const clearCancelled = useEffectEvent((target: string) => {
    args.onRouteParamClear?.(BRIDGE_OPEN_ROUTE_PARAM, target)
  })
  useEffect(() => {
    if (cancelledRequested) {
      clearCancelled(rawRequested)
    }
  }, [cancelledRequested, rawRequested])

  const shellUnavailable = isUnavailableShellState(session)
  useEffect(() => {
    if (shellUnavailable) {
      failHostStackTargetForRoute({ hostId, route: pageRoute })
    }
  }, [hostId, pageRoute, shellUnavailable])

  const pushNatively = useEffectEvent((target: string) => {
    args.onRouteParamClear?.(BRIDGE_OPEN_ROUTE_PARAM, target)
    // A screen opened on top while this page downloaded is newer than the tap.
    if (args.isFocused()) {
      args.openNatively(target)
    } else {
      failHostStackTargetForRoute({ hostId, route })
    }
  })
  useEffect(() => {
    if (goesNative) {
      pushNatively(requested)
    }
  }, [goesNative, requested])

  const clearRouteParam = (param: BridgeClearableRouteParam, value: string): void => {
    // Any `open` the page took, restored or tapped since, is newer than the place to restore.
    if (param === BRIDGE_OPEN_ROUTE_PARAM) {
      setRestore(null)
    }
    args.onRouteParamClear?.(param, value)
  }

  return {
    pageRoute,
    recordLocation: (href) => {
      if (sessionId !== null) {
        setLocated((current) =>
          current?.sessionId === sessionId && current.href === href ? current : { sessionId, href }
        )
      }
    },
    onRouteParamClear: clearRouteParam,
    onBridgeRouteParamClear: (param, value) => {
      clearRouteParam(param, value)
      acknowledgeHostStackTargetFromRouteParamClear({ hostId, route: pageRoute, param, value })
    },
    onRouteRefusedClear: (param, value) => {
      clearRouteParam(param, value)
      failHostStackTargetForRoute({ hostId, route: pageRoute })
    }
  }
}
