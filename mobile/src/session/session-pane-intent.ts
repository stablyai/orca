import { BRIDGE_OPEN_INTENT_ROUTE_PARAM } from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'

/** Names each accepted pane request: its page applies the request's bot item, or none, once per
 *  intent, and treats any later delivery of the same intent as an echo. */
export const SESSION_PANE_INTENT_PARAM = 'paneIntent'

// A session opened in its host list's place, so Back returns to what it was opened from, not a list nobody visited.
export const STANDALONE_SESSION_PARAM = 'standalone'

let paneIntents = 0

export function nextPaneIntent(): string {
  paneIntents += 1
  return `${Date.now().toString(36)}-${paneIntents}`
}

/** A provider subagent id as one URL-safe route value; null when it would pass the bridge's
 *  route-param limit, so the caller opens the parent instead of a truncated id. */
export function encodeSubagentRouteId(childId: string): string | null {
  // Contract stub (T05); T09 replaces this body.
  return childId
}

/** The provider subagent id a route value names, or null when it is not one this app encoded. */
export function decodeSubagentRouteId(value: string): string | null {
  // Contract stub (T05); T09 replaces this body.
  return value
}

/** The query fragment for a subagent open: its id and a fresh intent, or nothing. */
export function subagentPaneQuery(childId: string | undefined): string {
  return childId
    ? `&subagent=${encodeURIComponent(childId)}&${SESSION_PANE_INTENT_PARAM}=${encodeURIComponent(nextPaneIntent())}`
    : ''
}

/** A session screen's per-request params: forwarded to its page, never part of its remount identity. */
export const SESSION_REQUEST_PARAMS = [
  'paneKey',
  'botItem',
  'homeDraft',
  'subagent',
  BRIDGE_OPEN_INTENT_ROUTE_PARAM,
  SESSION_PANE_INTENT_PARAM
] as const

/** The params that name a session screen: a new pane request updates its page instead of remounting it. */
export function sessionScreenIdentity(
  params: Readonly<Record<string, string>>
): Record<string, string> {
  const requests: readonly string[] = SESSION_REQUEST_PARAMS
  return Object.fromEntries(Object.entries(params).filter(([key]) => !requests.includes(key)))
}

/** Same-screen taps merge params. A new target must never inherit a refused bot request or its pane. */
export function replaceBotRequest(previous: unknown, params: Readonly<Record<string, string>>) {
  if (!previous && !params.expectedBotRuntimeId) {
    return params
  }
  // The page ignores an echo of its initial open, often '1'.
  const openIntent =
    params.expectedBotRuntimeId && params.openIntent ? params.openIntent : nextPaneIntent()
  return {
    expectedBotRuntimeId: '',
    expectedBotSourceId: '',
    paneKey: '',
    paneIntent: params.paneKey || params.expectedBotRuntimeId ? openIntent : '',
    ...params,
    openIntent
  }
}
