import { useEffect, useEffectEvent, useMemo, useState } from 'react'
import { useRecordedPageSession } from '../../navigation/restore/launch-place-session'
import {
  MOBILE_WEB_PAGE_VERSION_CLEARS_OPEN_INTENT,
  MOBILE_WEB_PAGE_VERSION_OPENS_TARGETS
} from '../../transport/web-bundle/mobile-web-bundle-compat'
import { acceptsWorkspacePeerHref } from '../bridge/page-lifecycle/workspace-peer-route-support'
import { BRIDGE_MAX_ROUTE_PARAM_CHARS } from '../bridge/protocol/bridge-caps'
import type { BridgeInitRoute } from '../bridge/protocol/bridge-init-route'
import {
  BRIDGE_OPEN_INTENT_ROUTE_PARAM,
  BRIDGE_OPEN_ROUTE_PARAM,
  type BridgeClearableRouteParam
} from '../bridge/page-lifecycle/bridge-route-update'

type PageLocation = Readonly<{ sessionId: string; href: string }>

export function stripOpenIntentParam(href: string): string {
  if (!href.includes(BRIDGE_OPEN_INTENT_ROUTE_PARAM)) {
    return href
  }
  try {
    const url = new URL(href, 'orca-page://document')
    url.searchParams.delete(BRIDGE_OPEN_INTENT_ROUTE_PARAM)
    return `${url.pathname}${url.search}${url.hash}`
  } catch {
    return href
  }
}

// What `open` the shown page gets. It waits for the build the shell activates: a page older than `open` gets the target pushed natively,
// as it would hand back a route it doesn't serve. A document that replaces a lost one (renderer loss, retry) reopens where its page last was.
export function usePageOpenTarget(args: {
  route: BridgeInitRoute
  sessionId: string | null
  pageVersion: number | null
  isFocused: () => boolean
  openNatively: (href: string) => void
  onRouteParamClear?: (param: BridgeClearableRouteParam, value: string) => void
}): {
  pageRoute: BridgeInitRoute
  recordLocation: (href: string) => void
  onRouteParamClear: (param: BridgeClearableRouteParam, value: string) => void
} {
  const { route, sessionId, pageVersion } = args
  const recordPageSession = useRecordedPageSession()
  const [located, setLocated] = useState<PageLocation | null>(null)
  const [restore, setRestore] = useState<string | null>(null)
  const [openIntentOwner, setOpenIntentOwner] = useState<string | null>(null)
  if (sessionId !== null && located !== null && located.sessionId !== sessionId) {
    setLocated({ sessionId, href: located.href })
    // Only a place inside this screen, like a session its host list opened, that fits the param.
    const restorable =
      located.href.startsWith(`${route.pathname}/`) &&
      located.href.length <= BRIDGE_MAX_ROUTE_PARAM_CHARS
    setRestore(restorable ? located.href : null)
  }
  const requested = route.params?.[BRIDGE_OPEN_ROUTE_PARAM]
  const requestedOpenIntent = route.params?.[BRIDGE_OPEN_INTENT_ROUTE_PARAM]
  const requestedBotRuntime = route.params?.expectedBotRuntimeId
  // Older pages can consume the open intent without acknowledging its runtime.
  const nextOwner =
    requestedOpenIntent === undefined && requestedBotRuntime === undefined
      ? null
      : (openIntentOwner ?? sessionId)
  if (nextOwner !== openIntentOwner) {
    setOpenIntentOwner(nextOwner)
  }
  const opensTargets = pageVersion !== null && pageVersion >= MOBILE_WEB_PAGE_VERSION_OPENS_TARGETS
  const goesNative = requested !== undefined && pageVersion !== null && !opensTargets
  const replaced = sessionId !== null && openIntentOwner !== null && openIntentOwner !== sessionId
  const dropBotRuntime = requestedBotRuntime !== undefined && replaced
  const dropOpenIntent =
    requestedOpenIntent !== undefined &&
    ((pageVersion !== null && pageVersion < MOBILE_WEB_PAGE_VERSION_CLEARS_OPEN_INTENT) || replaced)
  const open = goesNative
    ? undefined
    : (requested ?? (opensTargets ? (restore ?? undefined) : undefined))

  const pageRoute = useMemo(() => {
    if (open === requested && !dropOpenIntent && !dropBotRuntime) {
      return route
    }
    const { [BRIDGE_OPEN_ROUTE_PARAM]: _requested, ...params } = route.params ?? {}
    if (dropOpenIntent) {
      delete params[BRIDGE_OPEN_INTENT_ROUTE_PARAM]
    }
    if (dropBotRuntime) {
      delete params.expectedBotRuntimeId
    }
    return {
      ...route,
      params: open === undefined ? params : { ...params, [BRIDGE_OPEN_ROUTE_PARAM]: open }
    }
  }, [dropBotRuntime, dropOpenIntent, open, requested, route])

  const pushNatively = useEffectEvent((target: string) => {
    args.onRouteParamClear?.(BRIDGE_OPEN_ROUTE_PARAM, target)
    // A screen opened on top while this page downloaded is newer than the tap.
    if (args.isFocused() && acceptsWorkspacePeerHref(target, true)) {
      args.openNatively(target)
    }
  })
  useEffect(() => {
    if (goesNative) {
      pushNatively(requested)
    }
  }, [goesNative, requested])

  const clearRequest = useEffectEvent((param: BridgeClearableRouteParam, value: string) =>
    args.onRouteParamClear?.(param, value)
  )
  useEffect(() => {
    if (dropOpenIntent) {
      clearRequest(BRIDGE_OPEN_INTENT_ROUTE_PARAM, requestedOpenIntent)
    }
    if (dropBotRuntime) {
      clearRequest('expectedBotRuntimeId', requestedBotRuntime)
    }
  }, [dropBotRuntime, dropOpenIntent, requestedBotRuntime, requestedOpenIntent])

  return {
    pageRoute,
    recordLocation: (rawHref) => {
      const href = stripOpenIntentParam(rawHref)
      recordPageSession(href)
      if (sessionId !== null) {
        setLocated((current) =>
          current?.sessionId === sessionId && current.href === href ? current : { sessionId, href }
        )
      }
    },
    onRouteParamClear: (param, value) => {
      // Any `open` the page took, restored or tapped since, is newer than the place to restore.
      if (param === BRIDGE_OPEN_ROUTE_PARAM) {
        setRestore(null)
      }
      args.onRouteParamClear?.(param, value)
    }
  }
}
