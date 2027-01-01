import * as z from 'zod'
import {
  BRIDGE_MAX_ROUTE_HREF_CHARS,
  BRIDGE_ROUTE_HREF_PATTERN
} from '../../mobile-web-shell/bridge/protocol/bridge-caps'
import { BridgeRouteTrailSchema } from '../../mobile-web-shell/bridge/protocol/bridge-init-route'
import { BRIDGE_OPEN_ROUTE_PARAM } from '../../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { focusedIndex } from '../../mobile-web-shell/routing/native-stack-return'
import { SESSION_REQUEST_PARAMS, STANDALONE_SESSION_PARAM } from '../../session/session-pane-intent'
import {
  HOST_SESSION_ROUTE,
  isStandaloneSessionHref,
  ITEM_ONLY_PARAM,
  type HostStackRouteTarget
} from '../host-stack-navigation'
import { hostParamMatches, isSameScreen } from '../host-stack-route-match'
import { stringifyRouteHref } from '../route-href'

export const RESTORE_WITHIN_MS = 4 * 60 * 60 * 1000
// Two launches in a row that never settled: the restored screen is what closes the app.
const MAX_UNSETTLED_LAUNCHES = 2

// One-shot requests and arrival notices: replaying one would repeat a tap, a draft or a toast.
const SPENT_PARAMS: ReadonlySet<string> = new Set([
  ...SESSION_REQUEST_PARAMS,
  ITEM_ONLY_PARAM,
  BRIDGE_OPEN_ROUTE_PARAM,
  'created',
  'warning',
  'setup',
  'hostWarning',
  'linkNotice',
  'notice',
  'new',
  'automation',
  'update',
  '#'
])

const LISTED_SPENT_PARAMS: ReadonlySet<string> = new Set([
  ...SPENT_PARAMS,
  STANDALONE_SESSION_PARAM
])

const placeHrefSchema = z
  .string()
  .max(BRIDGE_MAX_ROUTE_HREF_CHARS)
  .regex(BRIDGE_ROUTE_HREF_PATTERN)
  .startsWith('/h/')

const placeStackSchema = z.object({ screen: placeHrefSchema, trail: BridgeRouteTrailSchema })
/** The app's own host screen and everything its page had open, bottom first. */
export type PlaceStack = z.infer<typeof placeStackSchema>

const launchPlaceSchema = z.object({
  /** The host screen on top of Home, or null for Home itself. */
  href: placeHrefSchema.nullable(),
  stack: placeStackSchema.optional().catch(undefined),
  tab: z.string(),
  leftAt: z.number(),
  /** Launches in a row that restored this and never settled. */
  attempts: z.number().int().nonnegative()
})
export type LaunchPlace = z.infer<typeof launchPlaceSchema>

export type PlaceRoute = Readonly<{
  key?: string
  name: string
  params?: object
  state?: PlaceNavigationState
}>
export type PlaceNavigationState = Readonly<{ index?: number; routes: readonly PlaceRoute[] }>

export function readLaunchPlace(raw: string | null): LaunchPlace | null {
  if (raw === null) {
    return null
  }
  try {
    return launchPlaceSchema.safeParse(JSON.parse(raw)).data ?? null
  } catch {
    return null
  }
}

function readPlaceHref(href: string): string | null {
  return placeHrefSchema.safeParse(href).data ?? null
}

/** The host a place href belongs to, decoded. */
export function placeHostId(href: string): string | null {
  try {
    return decodeURIComponent(/^\/h\/([^/?]+)/.exec(href)?.[1] ?? '') || null
  } catch {
    return null
  }
}

/** A session href as the target a tap on that session opens, or null for any other screen. */
export function placeSessionTarget(href: string): HostStackRouteTarget | null {
  const match = /^\/h\/([^/?]+)\/session\/([^/?]+)(?:\?(.*))?$/.exec(href)
  if (match === null) {
    return null
  }
  try {
    return {
      name: HOST_SESSION_ROUTE,
      params: {
        ...Object.fromEntries(new URLSearchParams(match[3] ?? '')),
        hostId: decodeURIComponent(match[1]!),
        worktreeId: decodeURIComponent(match[2]!)
      }
    }
  } catch {
    return null
  }
}

function withoutParams(href: string, spent: ReadonlySet<string>): string {
  const [path = '', query = ''] = href.split('?')
  const kept = new URLSearchParams(
    [...new URLSearchParams(query)].filter(([key]) => !spent.has(key))
  ).toString()
  return kept === '' ? path : `${path}?${kept}`
}

// Before a nested stack first commits, React Navigation holds its one screen as the parent's params.
function focusedHostScreen(host: PlaceRoute): PlaceRoute | null {
  if (host.state) {
    return host.state.routes[focusedIndex(host.state)] ?? null
  }
  const params: { screen?: unknown; params?: unknown } = host.params ?? {}
  return typeof params.screen === 'string'
    ? { name: params.screen, params: params.params ?? {} }
    : null
}

// A session the host's page was asked to open and has not taken yet, so its page has not reported it.
function pendingOpenHref(params: object | undefined): string | null {
  const open: unknown = params && Reflect.get(params, BRIDGE_OPEN_ROUTE_PARAM)
  if (typeof open !== 'string' || open === '') {
    return null
  }
  try {
    return open.startsWith('/') ? open : decodeURIComponent(open)
  } catch {
    return null
  }
}

function hostParam(screen: PlaceRoute): unknown {
  return screen.params && Reflect.get(screen.params, 'hostId')
}

/** A host screen as an href that reopens it, without the one-shot params it was opened with. */
export function screenHref(screen: PlaceRoute): string {
  const params: Record<string, string | string[]> = {}
  for (const [key, value] of Object.entries(screen.params ?? {})) {
    const list = Array.isArray(value) && value.every((one) => typeof one === 'string')
    if (!SPENT_PARAMS.has(key) && value !== '' && (typeof value === 'string' || list)) {
      params[key] = value
    }
  }
  // Its first read must not start a server that was stopped meanwhile.
  if (screen.name === '[hostId]/automations' && params.server) {
    params.reopened = '1'
  }
  const pathname: `/h/${string}` = `/h/${screen.name.replace(/\/index$/, '')}`
  return stringifyRouteHref({ pathname, params })
}

// Expo Router wraps the app's stack in its own root navigator.
function appRoutes(state: PlaceNavigationState | undefined): readonly PlaceRoute[] {
  return (state?.routes ?? []).flatMap((route) =>
    route.name.startsWith('__') ? (route.state?.routes ?? []) : [route]
  )
}

/** Only Home is open, so nothing the user or a link opened would end up under a restored screen. */
export function isAtHome(state: PlaceNavigationState | undefined): boolean {
  const routes = appRoutes(state)
  return routes.length === 1 && routes[0]?.name === 'index'
}

/** What a screen's page last said it shows: its session, and its whole stack when it is more than one screen. */
export type PagePlace = Readonly<{ session: string | null; trail?: string[] }>

function placeStackOf(screen: PlaceRoute, page: PagePlace | undefined): PlaceStack | undefined {
  const native = readPlaceHref(screenHref(screen))
  return native !== null && page?.trail && pendingOpenHref(screen.params) === null
    ? { screen: native, trail: page.trail }
    : undefined
}

/** The host screen the phone shows, as what reopens it; `href` is null on Home and its own screens.
 *  `pageOf` answers what a screen's page last showed. */
export function placeOf(
  state: PlaceNavigationState | undefined,
  pageOf: (screen: PlaceRoute) => PagePlace | undefined
): Pick<LaunchPlace, 'href' | 'stack'> {
  // An overlay above the host screen is not a place to return to; what is beneath it is.
  const host = appRoutes(state).findLast((route) => route.name === 'h')
  const screen = host && focusedHostScreen(host)
  if (!screen) {
    return { href: null }
  }
  const page = pageOf(screen)
  const stack = placeStackOf(screen, page)
  const shown = pendingOpenHref(screen.params) ?? page?.session ?? null
  // A computer's page may only name a session of its own computer.
  const own = shown !== null && hostParamMatches(hostParam(screen), placeHostId(shown) ?? '')
  if (!own) {
    return { href: readPlaceHref(screenHref(screen)), stack }
  }
  // Its page calls every session that is its own entry standalone, but this one's list is beneath it in the app.
  const listed = host.state?.routes
    .slice(0, focusedIndex(host.state))
    .some(
      (route) =>
        route.name === '[hostId]/index' &&
        hostParamMatches(hostParam(route), placeHostId(shown) ?? '')
    )
  return {
    href: readPlaceHref(withoutParams(shown, listed ? LISTED_SPENT_PARAMS : SPENT_PARAMS)),
    stack
  }
}

function trailHolds(held: string, trail: readonly string[] | undefined): boolean {
  const heldTarget = placeSessionTarget(held)
  const top = trail?.findLast((href) => placeSessionTarget(href) !== null)
  const topTarget = top === undefined ? null : placeSessionTarget(top)
  return heldTarget !== null && topTarget !== null && isSameScreen(topTarget, heldTarget)
}

/** The session a page still counts as showing after it reports `href`, or null for its host's list. */
export function pageSessionAfter(
  held: string | null,
  href: string,
  trail?: readonly string[]
): string | null {
  if (placeSessionTarget(href) !== null) {
    return href
  }
  // A page names only sessions, so another of its screens (Source Control, Files) may be over one.
  // A standalone one has no list beneath to go back to; the page's stack tells a listed one apart.
  return held !== null && (isStandaloneSessionHref(held) || trailHolds(held, trail)) ? held : null
}

/** What a launch reopens, or null to start on Feed. */
export function launchPlaceToRestore(args: {
  place: LaunchPlace | null
  now: number
  /** A notification or link that names its own screen. */
  explicitLaunch: boolean
  pairedHostIds: ReadonlySet<string>
}): LaunchPlace | null {
  const { place } = args
  if (place === null || args.explicitLaunch || place.attempts >= MAX_UNSETTLED_LAUNCHES) {
    return null
  }
  const away = args.now - place.leftAt
  if (away < 0 || away > RESTORE_WITHIN_MS) {
    return null
  }
  if (place.href !== null && !args.pairedHostIds.has(placeHostId(place.href) ?? '')) {
    return { ...place, href: null, stack: undefined }
  }
  // A screen on the stack may be what closed the app last time, so the second try is its session alone.
  return place.attempts > 0 ? { ...place, stack: undefined } : place
}
