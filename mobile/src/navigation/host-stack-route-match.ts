import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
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

// A route's dynamic segments name its screen; a tap for the screen on show updates it instead of stacking a copy.
export function isSameScreen(
  focused: HostStackNavigationRoute,
  target: HostStackRouteTarget
): boolean {
  const segmentsMatch = [...target.name.matchAll(/\[(\w+)\]/g)].every(([, segment]) =>
    hostParamMatches(routeParam(focused.params, segment), target.params[segment] ?? '')
  )
  return (
    segmentsMatch &&
    paramExecutionHost(routeParam(focused.params, 'executionHost')) ===
      paramExecutionHost(target.params.executionHost) &&
    (routeParam(focused.params, 'expectedPeerFingerprint') ?? '') ===
      (target.params.expectedPeerFingerprint ?? '')
  )
}

/** Whether an href names the screen at `pathname` and `search`: the same path on another server or peer is a different one. */
export function hrefNamesScreen(href: string, pathname: string, search: URLSearchParams): boolean {
  const url = new URL(href, 'orca-page://document')
  return (
    decodedPathname(url.pathname) === decodedPathname(pathname) &&
    paramExecutionHost(url.searchParams.get('executionHost')) ===
      paramExecutionHost(search.get('executionHost')) &&
    (url.searchParams.get('expectedPeerFingerprint') ?? '') ===
      (search.get('expectedPeerFingerprint') ?? '')
  )
}

function decodedPathname(pathname: string): string {
  try {
    return decodeURIComponent(pathname)
  } catch {
    return pathname
  }
}
