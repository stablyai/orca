import { useEffect, useEffectEvent, useMemo, useState } from 'react'
import {
  MOBILE_WEB_PAGE_VERSION_CLEARS_OPEN_INTENT,
  MOBILE_WEB_PAGE_VERSION_OPENS_TARGETS
} from '../../transport/web-bundle/mobile-web-bundle-compat'
import { acceptsWorkspacePeerHref } from '../bridge/page-lifecycle/workspace-peer-route-support'
import { BRIDGE_MAX_ROUTE_PARAM_CHARS } from '../bridge/protocol/bridge-caps'
import type { BridgeInitRoute } from '../bridge/protocol/bridge-init-route'
import { hrefNamesScreen } from '../../navigation/host-stack-route-match'
import { readTrail, withoutArrivalParams } from '../../navigation/restore/route-trail'
import {
  BRIDGE_OPEN_INTENT_ROUTE_PARAM,
  BRIDGE_OPEN_ROUTE_PARAM,
  type BridgeClearableRouteParam
} from '../bridge/page-lifecycle/bridge-route-update'

type PageLocation = Readonly<{ sessionId: string; href: string; trail: readonly string[] | null }>

function sameScreen(a: string, b: string): boolean {
  const url = new URL(b, 'orca-page://document')
  return hrefNamesScreen(a, url.pathname, url.searchParams)
}

function sameTrail(a: readonly string[] | null, b: readonly string[] | null): boolean {
  return a === b || (a !== null && b !== null && a.join('\n') === b.join('\n'))
}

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
// as it would hand back a route it doesn't serve. A document that replaces a lost one (renderer loss, retry) rebuilds the stack
// its page last reported, so Back still returns through it; a page that reports none reopens where it last was.
export function usePageOpenTarget(args: {
  route: BridgeInitRoute
  sessionId: string | null
  pageVersion: number | null
  isFocused: () => boolean
  openNatively: (href: string) => void
  onRouteParamClear?: (param: BridgeClearableRouteParam, value: string) => void
}): {
  pageRoute: BridgeInitRoute
  recordLocation: (href: string, trail?: readonly string[]) => void
  onRouteParamClear: (param: BridgeClearableRouteParam, value: string) => void
} {
  const { route, sessionId, pageVersion } = args
  const [located, setLocated] = useState<PageLocation | null>(null)
  const [restore, setRestore] = useState<string | null>(null)
  const [restoreTrail, setRestoreTrail] = useState<readonly string[] | null>(null)
  const [openIntentOwner, setOpenIntentOwner] = useState<string | null>(null)
  if (sessionId !== null && located !== null && located.sessionId !== sessionId) {
    setLocated({ sessionId, href: located.href, trail: located.trail })
    // A stack the page could not report (too deep) is not rebuilt from an older one.
    setRestoreTrail(located.trail)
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
  // A tap or notification names its own target, which beats the stack to rebuild.
  const trail = requested === undefined ? restoreTrail : null
  // Sent beside the stack: a page that cannot rebuild it still reopens where it last was.
  const reopen = opensTargets ? (restore ?? undefined) : undefined
  const open = goesNative ? undefined : (requested ?? reopen)

  const pageRoute = useMemo(() => {
    const withTrail = (next: BridgeInitRoute): BridgeInitRoute => {
      if (trail === null) {
        return next
      }
      const { params: own, ...rest } = next
      return {
        ...rest,
        ...(own ? { params: withoutArrivalParams(own) } : {}),
        trail: [...trail]
      }
    }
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

  return {
    pageRoute,
    recordLocation: (rawHref, reported) => {
      const href = stripOpenIntentParam(rawHref)
      const trail = readTrail(reported)
      if (sessionId !== null) {
        setLocated((current) =>
          current?.sessionId === sessionId &&
          current.href === href &&
          sameTrail(current.trail, trail)
            ? current
            : { sessionId, href, trail }
        )
      }
    },
    onRouteParamClear: (param, value) => {
      // Any `open` the page took, restored or tapped since, is newer than the place to restore.
      if (param === BRIDGE_OPEN_ROUTE_PARAM) {
        setRestore(null)
        setRestoreTrail(null)
        // A tap for another screen outdates the reported stack until the page reports again.
        if (value === requested) {
          setLocated((current) => {
            const top = current?.trail?.at(-1)
            return current && top && !sameScreen(top, value) ? { ...current, trail: null } : current
          })
        }
      }
      args.onRouteParamClear?.(param, value)
    }
  }
}
