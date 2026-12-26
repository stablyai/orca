import { useEffect, useEffectEvent, useMemo, useState } from 'react'
import {
  SESSION_PANE_INTENT_PARAM,
  SESSION_REQUEST_PARAMS
} from '../../session/session-pane-intent'
import { useRecordedPageSession } from '../../navigation/restore/launch-place-session'
import {
  MOBILE_WEB_PAGE_VERSION_CLEARS_OPEN_INTENT,
  MOBILE_WEB_PAGE_VERSION_CLEARS_PANE_INTENT,
  MOBILE_WEB_PAGE_VERSION_OPENS_TARGETS
} from '../../transport/web-bundle/mobile-web-bundle-compat'
import type { HostStatusReply } from '../../transport/hosts/host-status-reply-schema'
import { acceptsWorkspacePeerHref } from '../bridge/page-lifecycle/workspace-peer-route-support'
import { BRIDGE_MAX_ROUTE_PARAM_CHARS } from '../bridge/protocol/bridge-caps'
import type { BridgeInitRoute } from '../bridge/protocol/bridge-init-route'
import { useOlderPageHomeChat } from './use-older-page-home-chat'
import type { HomeChatWriteCheck } from '../host-bridge/bridge-host-verdict-hold'
import {
  BRIDGE_OPEN_INTENT_ROUTE_PARAM,
  BRIDGE_OPEN_ROUTE_PARAM,
  type BridgeClearableRouteParam
} from '../bridge/page-lifecycle/bridge-route-update'

type PageLocation = Readonly<{ sessionId: string; href: string; trail?: string[] }>

// The pane intent and a pending Home Chat check can outlive the tap that opened the pane.
function asksOwnScreen(route: BridgeInitRoute): boolean {
  return SESSION_REQUEST_PARAMS.some(
    (param) => param !== SESSION_PANE_INTENT_PARAM && param !== 'homeChat' && route.params?.[param]
  )
}

function stripOpenIntentParam(href: string): string {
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
// as it would hand back a route it doesn't serve. A document that replaces a lost one (renderer loss, retry) gets the stack its page last reported
// to rebuild, so Back still returns through it, and reopens where that page last was when it can't.
export function usePageOpenTarget(args: {
  route: BridgeInitRoute
  hostId: string
  sessionId: string | null
  pageVersion: number | null
  hostStatus: HostStatusReply | null
  isFocused: () => boolean
  openNatively: (href: string) => void
  onRouteParamClear?: (param: BridgeClearableRouteParam, value: string) => void
}): {
  pageRoute: BridgeInitRoute
  /** The shell is confirming the Home Chat for an older page: nobody may use the page until then. */
  held: boolean
  hostStatus: HostStatusReply | null
  homeChatCheck: HomeChatWriteCheck
  /** Keeps where the page is, and returns it without its spent open intent. */
  recordLocation: (href: string, trail?: string[]) => string
  /** Lost on screen, a page may have been failed by a screen on its stack, so the next one starts without it. */
  pageLost: (offScreen: boolean) => void
  onRouteParamClear: (param: BridgeClearableRouteParam, value: string) => void
} {
  const { route, sessionId, pageVersion } = args
  const recordPageSession = useRecordedPageSession()
  const [located, setLocated] = useState<PageLocation | null>(null)
  const [restore, setRestore] = useState<string | null>(null)
  const [openIntentOwner, setOpenIntentOwner] = useState<string | null>(null)
  if (sessionId !== null && located !== null && located.sessionId !== sessionId) {
    setLocated({ ...located, sessionId })
    // Only a place inside this screen, like a session its host list opened, that fits the param.
    const restorable =
      located.href.startsWith(`${route.pathname}/`) &&
      located.href.length <= BRIDGE_MAX_ROUTE_PARAM_CHARS
    setRestore(restorable ? located.href : null)
  }
  const requested = route.params?.[BRIDGE_OPEN_ROUTE_PARAM]
  const requestedOpenIntent = route.params?.[BRIDGE_OPEN_INTENT_ROUTE_PARAM]
  const nextOwner = requestedOpenIntent === undefined ? null : (openIntentOwner ?? sessionId)
  if (nextOwner !== openIntentOwner) {
    setOpenIntentOwner(nextOwner)
  }
  const opensTargets = pageVersion !== null && pageVersion >= MOBILE_WEB_PAGE_VERSION_OPENS_TARGETS
  const goesNative = requested !== undefined && pageVersion !== null && !opensTargets
  const dropOpenIntent =
    requestedOpenIntent !== undefined &&
    ((pageVersion !== null && pageVersion < MOBILE_WEB_PAGE_VERSION_CLEARS_OPEN_INTENT) ||
      (sessionId !== null && openIntentOwner !== null && openIntentOwner !== sessionId))
  const open = goesNative
    ? undefined
    : (requested ?? (opensTargets ? (restore ?? undefined) : undefined))

  const trail = located?.trail
  const pageRoute = useMemo(() => {
    const withTrail = (next: BridgeInitRoute): BridgeInitRoute =>
      trail && !asksOwnScreen(next) ? { ...next, trail } : next
    if (open === requested && !dropOpenIntent) {
      return withTrail(route)
    }
    const { [BRIDGE_OPEN_ROUTE_PARAM]: _requested, ...params } = route.params ?? {}
    if (dropOpenIntent) {
      delete params[BRIDGE_OPEN_INTENT_ROUTE_PARAM]
    }
    return withTrail({
      ...route,
      params: open === undefined ? params : { ...params, [BRIDGE_OPEN_ROUTE_PARAM]: open }
    })
  }, [dropOpenIntent, open, requested, route, trail])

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

  const clearOpenIntent = useEffectEvent((v: string) =>
    args.onRouteParamClear?.(BRIDGE_OPEN_INTENT_ROUTE_PARAM, v)
  )
  useEffect(() => {
    if (dropOpenIntent && requestedOpenIntent !== undefined) {
      clearOpenIntent(requestedOpenIntent)
    }
  }, [dropOpenIntent, requestedOpenIntent])

  const homeChat = useOlderPageHomeChat({
    route: pageRoute,
    hostId: args.hostId,
    pageVersion,
    hostStatus: args.hostStatus,
    onRouteParamClear: (param, value) => {
      // Any `open` the page took, restored or tapped since, is newer than the place to restore.
      if (param === BRIDGE_OPEN_ROUTE_PARAM) {
        setRestore(null)
      }
      // Earlier pages only acknowledge the pane itself.
      if (
        param === 'paneKey' &&
        pageVersion !== null &&
        pageVersion < MOBILE_WEB_PAGE_VERSION_CLEARS_PANE_INTENT &&
        route.params?.expectedBotRuntimeId &&
        route.params.paneKey === value &&
        route.params.paneIntent
      ) {
        args.onRouteParamClear?.('paneIntent', route.params.paneIntent)
        return
      }
      args.onRouteParamClear?.(param, value)
    }
  })

  return {
    pageRoute: homeChat.route,
    held: homeChat.held,
    homeChatCheck: homeChat.check,
    hostStatus: homeChat.hostStatus,
    recordLocation: (rawHref, reportedTrail) => {
      const href = stripOpenIntentParam(rawHref)
      recordPageSession(href)
      if (sessionId !== null) {
        setLocated({ sessionId, href, trail: reportedTrail })
      }
      return href
    },
    pageLost: (offScreen) => {
      if (!offScreen) {
        setLocated((current) => current && { ...current, trail: undefined })
      }
    },
    onRouteParamClear: homeChat.onRouteParamClear
  }
}
