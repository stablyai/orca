import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { replaceBotRequest } from '../session/session-pane-intent'
import { focusedIndex } from '../mobile-web-shell/routing/native-stack-return'
import {
  HOST_GROUP_ROUTE,
  type HostStackNavigationRoute,
  type HostStackNavigationState,
  type HostStackRouteTarget
} from './host-stack-navigation'
import { firstParam, readWorkspaceRouteExecutionHost } from './route-param-reader'

// Match decoded and encoded ids so slash/hash/percent host ids recognize their own push.
export function hostParamMatches(param: unknown, expectedHostId: string): boolean {
  if (typeof param !== 'string') {
    return false
  }
  if (param === expectedHostId) {
    return true
  }
  try {
    return decodeURIComponent(param) === expectedHostId
  } catch {
    return false
  }
}

export function focusedRouteOf(
  state: HostStackNavigationState
): HostStackNavigationRoute | undefined {
  return state.routes[focusedIndex(state)]
}

// Find the focused h route through Expo’s internal root navigator as well as callers already inside the root stack.
export function focusedHostRoute(state: HostStackNavigationState): HostStackNavigationRoute | null {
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

function routeParam(params: HostStackNavigationRoute['params'], name: string): unknown {
  return params ? Object.entries(params).find(([key]) => key === name)?.[1] : undefined
}

export function paramExecutionHost(value: unknown): string {
  if (value === undefined || value === null) {
    return ''
  }
  if (typeof value !== 'string' && !Array.isArray(value)) {
    return `invalid:${String(value)}`
  }
  const raw = firstParam(value).trim()
  if (raw === '' || raw === LOCAL_EXECUTION_HOST_ID) {
    return ''
  }
  return readWorkspaceRouteExecutionHost(raw) ?? `invalid:${raw}`
}

// A group room's `ssh:` is the paired desktop's own room (parseGroupRouteExecutionHost), not another place.
export function groupParamExecutionHost(value: unknown): string {
  const host = paramExecutionHost(value)
  return parseExecutionHostId(host)?.kind === 'ssh' ? '' : host
}

// A route's dynamic segments name its screen; a tap for the screen on show updates it instead of stacking a copy.
export function isSameScreen(
  focused: HostStackNavigationRoute,
  target: HostStackRouteTarget
): boolean {
  const executionHostOf =
    target.name === HOST_GROUP_ROUTE ? groupParamExecutionHost : paramExecutionHost
  const segmentsMatch = [...target.name.matchAll(/\[(\w+)\]/g)].every(([, segment]) =>
    hostParamMatches(routeParam(focused.params, segment), target.params[segment] ?? '')
  )
  return (
    segmentsMatch &&
    executionHostOf(routeParam(focused.params, 'executionHost')) ===
      executionHostOf(target.params.executionHost) &&
    (routeParam(focused.params, 'expectedPeerFingerprint') ?? '') ===
      (target.params.expectedPeerFingerprint ?? '')
  )
}

// Names each open of a room on show, since its page moves between threads without touching native params.
export const GROUP_ROOM_OPEN_PARAM = 'roomOpen'
let groupRoomOpens = 0

// Params merge in place, so a main room's empty threadId clears the thread that was open.
export function inPlaceParams(target: HostStackRouteTarget): Readonly<Record<string, string>> {
  return target.name === HOST_GROUP_ROUTE
    ? { threadId: '', ...target.params, [GROUP_ROOM_OPEN_PARAM]: String(++groupRoomOpens) }
    : target.params
}

export function sessionUpdateParams(
  focused: HostStackNavigationRoute,
  target: HostStackRouteTarget
) {
  // A pane request names its whole item intent: without an item it ends an earlier one.
  const params = target.params.paneKey ? { botItem: '', ...target.params } : target.params
  return replaceBotRequest(routeParam(focused.params, 'expectedBotRuntimeId'), params)
}
