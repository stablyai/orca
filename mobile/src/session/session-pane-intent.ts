import { BRIDGE_OPEN_INTENT_ROUTE_PARAM } from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'

/** Names each accepted pane request: its page applies the request's bot item, or none, once per
 *  intent, and treats any later delivery of the same intent as an echo. */
export const SESSION_PANE_INTENT_PARAM = 'paneIntent'

let paneIntents = 0

export function nextPaneIntent(): string {
  paneIntents += 1
  return `${Date.now().toString(36)}-${paneIntents}`
}

/** A session screen's per-request params: forwarded to its page, never part of its remount identity. */
// `paneView` (Orca Cloud): the view a notification tap asks the pane to open on.
export const SESSION_REQUEST_PARAMS = [
  'paneKey',
  'paneView',
  'botItem',
  'homeDraft',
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
