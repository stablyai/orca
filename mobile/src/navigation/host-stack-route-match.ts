import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { replaceBotRequest } from '../session/session-pane-intent'
import type { HostStackNavigationRoute, HostStackRouteTarget } from './host-stack-navigation'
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

// The paired desktop owns an SSH workspace's group rooms, so `ssh:` names the desktop's own room.
function groupParamExecutionHost(value: unknown): string {
  const host = paramExecutionHost(value)
  return parseExecutionHostId(host)?.kind === 'ssh' ? '' : host
}

// A route's dynamic segments name its screen; a tap for the screen on show updates it instead of stacking a copy.
export function isSameScreen(
  focused: HostStackNavigationRoute,
  target: HostStackRouteTarget
): boolean {
  const executionHostOf =
    target.params.groupId === undefined ? paramExecutionHost : groupParamExecutionHost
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

export function inPlaceParams(focused: HostStackNavigationRoute, target: HostStackRouteTarget) {
  // Params merge into the screen on show, so a group's main room must clear the thread it replaces.
  if (target.params.groupId !== undefined) {
    return { threadId: '', ...target.params }
  }
  // A pane request names its whole item intent: without an item it ends an earlier one.
  const params = target.params.paneKey ? { botItem: '', ...target.params } : target.params
  return replaceBotRequest(routeParam(focused.params, 'expectedBotRuntimeId'), params)
}
