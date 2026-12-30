import { BRIDGE_OPEN_INTENT_ROUTE_PARAM } from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { BRIDGE_MAX_ROUTE_PARAM_CHARS } from '../mobile-web-shell/bridge/protocol/bridge-caps'
import {
  decodeCanonicalBase64Bytes,
  encodeBase64Bytes
} from '../transport/encryption/base64-byte-codec'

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

const SUBAGENT_ROUTE_ID_PREFIX = 'b64.'
const BASE64URL_PAYLOAD = /^[A-Za-z0-9_-]*$/

/** A provider subagent id as one URL-safe route value; null when it would pass the bridge's
 *  route-param limit, so the caller opens the parent instead of a truncated id. */
export function encodeSubagentRouteId(childId: string): string | null {
  if (childId.length === 0) {
    return null
  }
  // Why: base64url keeps '%' out of the value, which Expo Router would decode a second time.
  const payload = encodeBase64Bytes(new TextEncoder().encode(childId))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
  const value = `${SUBAGENT_ROUTE_ID_PREFIX}${payload}`
  return value.length <= BRIDGE_MAX_ROUTE_PARAM_CHARS ? value : null
}

/** The provider subagent id a route value names, or null when it is not one this app encoded. */
export function decodeSubagentRouteId(value: string): string | null {
  if (!value.startsWith(SUBAGENT_ROUTE_ID_PREFIX)) {
    return null
  }
  const payload = value.slice(SUBAGENT_ROUTE_ID_PREFIX.length)
  if (!BASE64URL_PAYLOAD.test(payload) || payload.length % 4 === 1) {
    return null
  }
  const base64 = payload.replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')
  const bytes = decodeCanonicalBase64Bytes(padded)
  if (!bytes) {
    return null
  }
  const text = new TextDecoder().decode(bytes)
  // Why: a lenient decoder maps invalid UTF-8 to U+FFFD, so re-encoding would not reproduce the input.
  return text.length > 0 && encodeBase64Bytes(new TextEncoder().encode(text)) === padded
    ? text
    : null
}

/** The query fragment for a pane open: its key, then for a subagent its id and a fresh intent; nothing without a pane. */
export function paneQuery(paneKey: string | undefined, childId?: string): string {
  if (!paneKey) {
    return ''
  }
  const subagent = childId ? encodeSubagentRouteId(childId) : null
  const pane = `&paneKey=${encodeURIComponent(paneKey)}`
  return subagent
    ? `${pane}&subagent=${subagent}&${SESSION_PANE_INTENT_PARAM}=${encodeURIComponent(nextPaneIntent())}`
    : pane
}

/** A session screen's per-request params: forwarded to its page, never part of its remount identity. */
export const SESSION_REQUEST_PARAMS = [
  'paneKey',
  'botItem',
  'homeDraft',
  'subagent',
  'expectedBotRuntimeId',
  'expectedBotSourceId',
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
