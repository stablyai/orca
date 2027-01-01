import { BridgeInitRouteSchema, type BridgeInitRoute } from '../protocol/bridge-init-route'
import { shellScreenRouteKey } from '../../routing/shell-screen-route'
import { BRIDGE_PROTOCOL_VERSION } from '../protocol/bridge-frame-fields'

// Reuse init for same-screen pane updates: it already carries route and is reread on every ready, avoiding a new shell-to-page opcode.

// The page clears a one-shot param only after applying it, naming the consumed value. A newer native tap survives the holder’s comparison.
// Track no delivery: after a refused post, the next document’s ready receives the latest held route.
export const BRIDGE_ROUTE_PARAM_CLEAR = 'route-param-clear'

// A target the page opens inside its own document instead of the shell pushing a second one (page version 2).
export const BRIDGE_OPEN_ROUTE_PARAM = 'open'

// Marks an explicit user navigation into a session route so reclaimed-page remounts stay passive.
export const BRIDGE_OPEN_INTENT_ROUTE_PARAM = 'openIntent'

// Asks the session page to open one new shell tab, once per distinct value.
export const BRIDGE_NEW_TERMINAL_ROUTE_PARAM = 'newTerminal'

// Close the clearable-param set so the page can consume only shell-provided requests, not edit arbitrary native route state.
export const BRIDGE_CLEARABLE_ROUTE_PARAMS = [
  'paneKey',
  'botItem',
  'homeDraft',
  'expectedBotRuntimeId',
  'paneIntent',
  BRIDGE_OPEN_ROUTE_PARAM,
  BRIDGE_OPEN_INTENT_ROUTE_PARAM,
  BRIDGE_NEW_TERMINAL_ROUTE_PARAM
] as const

export type BridgeClearableRouteParam = (typeof BRIDGE_CLEARABLE_ROUTE_PARAMS)[number]

// The page's ask to erase a one-shot param it applied, naming the value it consumed.
export function routeParamClearFrame(param: BridgeClearableRouteParam, value: string) {
  return {
    v: BRIDGE_PROTOCOL_VERSION,
    type: 'notify',
    name: BRIDGE_ROUTE_PARAM_CLEAR,
    param,
    value
  } as const
}

// Share shellScreenRouteKey with remount identity; deduplicate routes on both sides because every ready republishes the held route.
export function bridgeRouteMoved(
  held: BridgeInitRoute | null,
  next: BridgeInitRoute | null
): boolean {
  if (held === null || next === null) {
    return held !== next
  }
  return shellScreenRouteKey(held) !== shellScreenRouteKey(next)
}

// Both hold/send advance the route for the next ready; only send posts now. Post handoff alone does not consume the one-shot param.
type BridgeRouteUpdate =
  | { readonly kind: 'send'; readonly route: BridgeInitRoute }
  | { readonly kind: 'hold'; readonly route: BridgeInitRoute }
  | { readonly kind: 'refuse'; readonly issue: string }

// Validate against the page’s reader and shared route identity; another screen requires shell remount, never an in-place init.
export function readBridgeRouteUpdate(args: {
  held: BridgeInitRoute | null
  next: BridgeInitRoute
  deliverable: boolean
}): BridgeRouteUpdate {
  const { held } = args
  const parsed = BridgeInitRouteSchema.safeParse(args.next)
  if (held === null || !parsed.success) {
    return { kind: 'refuse', issue: held === null ? 'no-route' : 'unreadable-route' }
  }
  if (parsed.data.pathname !== held.pathname) {
    return { kind: 'refuse', issue: 'not-this-screen' }
  }
  const moved = bridgeRouteMoved(held, parsed.data)
  return { kind: moved && args.deliverable ? 'send' : 'hold', route: parsed.data }
}
