import { BridgeInitRouteSchema, type BridgeInitRoute } from '../protocol/bridge-init-route'
import { shellScreenRouteKey } from '../../routing/shell-screen-route'
import { BRIDGE_PROTOCOL_VERSION } from '../protocol/bridge-frame-fields'

// Reuse init for same-screen pane updates: it already carries route and is reread on every ready, avoiding a new shell-to-page opcode.

// The page clears a one-shot param only after applying it, naming the consumed value. A newer native tap survives the holder’s comparison (ruling 34).
// Track no delivery: after a refused post, the next document’s ready receives the latest held route.
export const BRIDGE_ROUTE_PARAM_CLEAR = 'route-param-clear'

// Sent by the session pane consumer only after the requested pane is actually selected (separate from route clearing).
export const BRIDGE_PANE_TARGET_APPLIED_NOTIFY = 'pane-target-applied'

export type BridgePaneTargetApplied = Readonly<{
  worktreeId: string
  paneKey: string
  paneIntent?: string
  executionHost?: string
}>

// A target the page opens inside its own document instead of the shell pushing a second one (page version 2).
export const BRIDGE_OPEN_ROUTE_PARAM = 'open'

// Close the clearable-param set so the page can consume only shell-provided requests, not edit arbitrary native route state.
export const BRIDGE_CLEARABLE_ROUTE_PARAMS = [
  'paneKey',
  'botItem',
  'homeDraft',
  BRIDGE_OPEN_ROUTE_PARAM
] as const

export type BridgeClearableRouteParam = (typeof BRIDGE_CLEARABLE_ROUTE_PARAMS)[number]

// The page's ask to erase a one-shot param it received, naming the consumed value and original pane intent when present.
export function routeParamClearFrame(
  param: BridgeClearableRouteParam,
  value: string,
  intent?: string
) {
  return {
    v: BRIDGE_PROTOCOL_VERSION,
    type: 'notify',
    name: BRIDGE_ROUTE_PARAM_CLEAR,
    param,
    value,
    ...(intent !== undefined && intent !== '' ? { intent } : {})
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
export type BridgeRouteUpdate =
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
