import {
  BRIDGE_MAX_ROUTE_HREF_CHARS,
  BRIDGE_MAX_ROUTE_TRAIL_ENTRIES,
  BRIDGE_ROUTE_HREF_PATTERN
} from '../../mobile-web-shell/bridge/protocol/bridge-caps'
import { stringifyRouteHref } from '../route-href'

// Deep enough for a chat, its worker and that worker's own workers; a longer stack is not restored.
const ROUTE_TRAIL_MAX_ENTRIES = BRIDGE_MAX_ROUTE_TRAIL_ENTRIES

// Spent once a screen has mounted, though its route still holds them.
const ARRIVAL_ROUTE_PARAMS: readonly string[] = [
  'created',
  'warning',
  'setup',
  'hostWarning',
  'linkNotice',
  'new',
  'automation'
]

// One-shot requests and arrival notices: replaying them would repeat a tap, a draft or a toast.
const SPENT_ROUTE_PARAMS: readonly string[] = [
  ...ARRIVAL_ROUTE_PARAMS,
  'paneKey',
  'paneIntent',
  'botItem',
  'homeDraft',
  'openIntent',
  'open',
  'itemOnly',
  // React Navigation's own nested-navigation params.
  'screen',
  'params',
  'initial',
  'state'
]

/** A screen's own params for a replacement page: pending requests stay, mount arrivals do not. */
export function withoutArrivalParams<T>(params: Record<string, T>): Record<string, T> {
  return Object.fromEntries(
    Object.entries(params).filter(([key]) => !ARRIVAL_ROUTE_PARAMS.includes(key))
  )
}

export type TrailRoute = Readonly<{ name: string; params?: object }>

/** A host-stack route as an href that reopens it: its identity, and `paneKey` when the pane it shows is known. Null when it cannot be one. */
export function trailHrefOf(route: TrailRoute, paneKey?: string | null): string | null {
  const params: Record<string, string | string[]> = {}
  for (const [key, value] of Object.entries(route.params ?? {})) {
    if (SPENT_ROUTE_PARAMS.includes(key) || value === undefined || value === '') {
      continue
    }
    // A catch-all segment is a list.
    const list = Array.isArray(value) && value.every((one) => typeof one === 'string')
    if (typeof value !== 'string' && !list) {
      return null
    }
    params[key] = value
  }
  if (paneKey) {
    params.paneKey = paneKey
  }
  const pathname: `/h/${string}` = `/h/${route.name.replace(/\/index$/, '')}`
  const href = stringifyRouteHref({
    pathname,
    params
  })
  return isTrailHref(href) && !href.includes('[') ? href : null
}

export function isTrailHref(href: unknown): href is string {
  return (
    typeof href === 'string' &&
    href.length > 0 &&
    href.length <= BRIDGE_MAX_ROUTE_HREF_CHARS &&
    BRIDGE_ROUTE_HREF_PATTERN.test(href) &&
    href.startsWith('/h/')
  )
}

/** The whole stack or nothing: a trail missing an entry would send Back to the wrong screen. */
export function trailOf(
  routes: readonly (TrailRoute & { key?: string })[],
  paneOf: (routeKey: string) => string | null = () => null
): readonly string[] | null {
  if (routes.length === 0 || routes.length > ROUTE_TRAIL_MAX_ENTRIES) {
    return null
  }
  const hrefs: string[] = []
  for (const route of routes) {
    const href = trailHrefOf(route, route.key ? paneOf(route.key) : null)
    if (href === null) {
      return null
    }
    hrefs.push(href)
  }
  return hrefs
}

export function readTrail(value: unknown): readonly string[] | null {
  return Array.isArray(value) &&
    value.length > 0 &&
    value.length <= ROUTE_TRAIL_MAX_ENTRIES &&
    value.every(isTrailHref)
    ? value
    : null
}
